#include "dashboard.hpp"

#include <algorithm>
#include <cerrno>
#include <csignal>
#include <cstdlib>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <sys/eventfd.h>
#include <sys/socket.h>

namespace jetanvil::viz::detail {
namespace {

using namespace std::chrono_literals;

// Lock order: lifetime (start, stop, fork), descriptors (socket ownership).
// The worker never takes lifetime, so joining it cannot deadlock with fork.
std::mutex lifetime, descriptors;
Server* servers = nullptr;

void dispose(int& fd) noexcept {
    if (fd >= 0) ::close(fd);
    fd = -1;
}

struct Client {
    std::string input;
    Response output;
    size_t sent = 0;
    Clock::time_point deadline;
    bool idle = false;

    bool step(int fd, Dashboard& data) {
        if (!output.data.empty()) {
            // Send headers and shared JPEG separately. A slow reader retains one frame, never a queue.
            const auto* frame = output.pull ? output.pull->frame.get() : nullptr;
            std::string_view bytes = output.data;
            if (sent >= output.data.size() && frame)
                bytes = std::string_view(frame->jpeg).substr(sent - output.data.size());
            else
                bytes.remove_prefix(sent);
            auto n = send(fd, bytes.data(), bytes.size(), MSG_NOSIGNAL);
            if (n < 0) return errno == EINTR || errno == EAGAIN;
            if (!n) return false;
            sent += static_cast<size_t>(n);
            if (sent < output.data.size() + (frame ? frame->jpeg.size() : 0)) return true;
            if (!output.keep) return false;
            *this = Client{};
            idle = true;
            deadline = Clock::now() + 1500ms;
            return true;
        }

        if (output.pull || output.edit) return false;  // No pipelining while a response is pending.
        char buf[8192 + 2048];
        auto n = recv(fd, buf, sizeof buf - input.size(), 0);
        if (n < 0) return errno == EINTR || errno == EAGAIN;
        if (!n) return false;
        if (idle) {
            idle = false;
            deadline = Clock::now() + 2s;
        }
        input.append(buf, static_cast<size_t>(n));
        if (output.required && input.size() < output.required) return true;
        if (input.find("\r\n\r\n") == std::string::npos) return input.size() < 8192;
        output = respond(data, input);
        if (!output.required) deadline = output.edit ? output.edit->start + 850ms : Clock::now() + 1s;
        return true;
    }
};

}  // namespace

bool Server::owner() const noexcept { return pid == getpid(); }

void Server::beforeFork() {
    lifetime.lock();
    descriptors.lock();
}

void Server::afterFork() {
    descriptors.unlock();
    lifetime.unlock();
}

void Server::detach() {
    // Only close our inherited descriptors. shutdown() would break the parent.
    for (auto* p = servers; p; p = p->next) p->release();
    servers = nullptr;
    afterFork();
}

void Server::shutdownAll() {
    std::lock_guard lock(lifetime);
    while (servers) servers->stopLocked();
}

void Server::release() noexcept {
    dispose(listener);
    dispose(issuer);
    dispose(invitations);
    dispose(wake);
    for (int& client : clients) dispose(client);
}

const char* Server::start() {
    std::lock_guard lock(lifetime);
    static const bool registered = pthread_atfork(beforeFork, afterFork, detach) == 0
                                   && std::atexit(shutdownAll) == 0;
    if (!registered) return "Cannot register dashboard cleanup.";
    clients.fill(-1);
    listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    int reuse = 1;
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = htons(static_cast<std::uint16_t>(dashboard.port));
    if (listener < 0 || wake < 0
        || setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse)
        || bind(listener, reinterpret_cast<sockaddr*>(&address), sizeof address)
        || listen(listener, 8)) {
        bool occupied = errno == EADDRINUSE;
        release();
        return occupied ? "Dashboard port is already in use." : "Cannot listen on the dashboard port.";
    }

    openInvitations();

    // Inherit a blocked mask instead of changing any process-wide signal handler.
    sigset_t all, previous;
    sigfillset(&all);
    if (pthread_sigmask(SIG_SETMASK, &all, &previous)) {
        release();
        return "Cannot set the dashboard thread signal mask.";
    }
    running = true;
    try {
        worker = std::thread([this] {
            try {
                dashboard.controls.listen(wake);
                dashboard.preview.start(wake);
                run();
            } catch (...) {
                failed = true;
            }
            running = false;
            dashboard.controls.detach();
            dashboard.preview.stop();
            std::lock_guard guard(descriptors);
            // A just-forked child may not have run its cleanup yet. Stop listening
            // in the owner before closing, even if the descriptor is still shared.
            shutdown(listener, SHUT_RDWR);
            dispose(listener);
            dispose(issuer);
            dispose(invitations);
            for (int& client : clients) dispose(client);
        });
    } catch (...) {
        pthread_sigmask(SIG_SETMASK, &previous, nullptr);
        running = false;
        release();
        return "Cannot start the dashboard thread.";
    }
    pthread_sigmask(SIG_SETMASK, &previous, nullptr);
    next = servers;
    servers = this;
    return nullptr;
}

void Server::stop() noexcept {
    std::lock_guard lock(lifetime);
    stopLocked();
}

void Server::stopLocked() noexcept {
    if (!worker.joinable()) return;
    running = false;
    std::uint64_t one = 1;
    while (write(wake, &one, sizeof one) < 0 && errno == EINTR) {}
    worker.join();
    auto** link = &servers;
    while (*link != this) link = &(*link)->next;
    *link = next;
    release();
}

void Server::run() {
    std::array<Client, slots> state{};
    std::array<pollfd, slots + 3> fds{};
    Clock::time_point resume{}, issueDeadline{}, retryInvitations{};
    while (running) {
        fds[0] = {wake, POLLIN, 0};
        fds[1] = {listener, POLLIN, 0};
        auto now = Clock::now();
        int timeout = -1;
        if (now < resume) {
            fds[1].fd = -1;  // A waiting connection would wake us again at once.
            timeout = static_cast<int>(std::chrono::ceil<std::chrono::milliseconds>(resume - now).count());
        }
        // The optional invitation channel has its own deadline and never consumes an HTTP slot.
        if (issuer >= 0 && now >= issueDeadline) {
            std::lock_guard lock(descriptors);
            dispose(issuer);
        }
        fds.back() = {issuer >= 0 ? issuer : invitations, POLLIN, 0};
        if (issuer >= 0 || now < retryInvitations) {
            auto until = issuer >= 0 ? issueDeadline : retryInvitations;
            if (issuer < 0) fds.back().fd = -1;
            auto ms = static_cast<int>(std::chrono::ceil<std::chrono::milliseconds>(until - now).count());
            if (timeout < 0 || ms < timeout) timeout = ms;
        }
        for (size_t i = 0; i < slots; ++i) {
            auto& client = state[i];
            if (clients[i] >= 0) {
                auto& output = client.output;
                if (output.pull && output.data.empty() && output.pull->ready(now >= client.deadline)) {
                    try {
                        finishPull(output);
                        client.deadline = now + (output.pull && output.pull->frame ? 12s : 1s);
                    } catch (...) {
                        client.deadline = now;
                    }
                }
                if (output.edit && (output.edit->status.load() || now >= client.deadline)) {
                    try {
                        finishEdit(output);
                        client.deadline = now + 1s;
                    } catch (...) {
                        client.deadline = now;
                    }
                }
                auto left = std::chrono::ceil<std::chrono::milliseconds>(client.deadline - now).count();
                if (left <= 0) {
                    client = Client{};
                    std::lock_guard lock(descriptors);
                    dispose(clients[i]);
                } else if (timeout < 0 || left < timeout) {
                    timeout = static_cast<int>(left);
                }
            }
            short events = client.output.data.empty() ? POLLIN : POLLOUT;
            fds[i + 2] = {clients[i], events, 0};
        }
        if (poll(fds.data(), fds.size(), timeout) < 0) {
            if (errno == EINTR) continue;
            failed = true;
            break;
        }
        if (!running) break;
        if (fds[0].revents) {
            std::uint64_t count;
            while (read(wake, &count, sizeof count) < 0 && errno == EINTR) {}
        }
        for (size_t i = 0; i < slots && running; ++i) {
            auto& fd = fds[i + 2];
            if (!fd.revents) continue;
            try {
                if ((fd.revents & fd.events) && Clock::now() < state[i].deadline
                    && state[i].step(fd.fd, dashboard)) continue;
            } catch (...) {
                // Reject only this client on serialization or input errors.
            }
            state[i] = Client{};
            std::lock_guard lock(descriptors);
            dispose(clients[i]);
        }
        if (fds.back().revents) {
            if (issuer >= 0) {
                try {
                    if (Clock::now() < issueDeadline) answerInvitation();
                } catch (...) {
                    // A failed invitation must not interrupt the dashboard.
                }
                std::lock_guard lock(descriptors);
                dispose(issuer);
            } else {
                std::lock_guard lock(descriptors);
                issuer = accept4(invitations, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
                if (issuer < 0) retryInvitations = Clock::now() + 200ms;
                else if (inviter()) issueDeadline = Clock::now() + 200ms;
                else dispose(issuer);
            }
        }
        if (fds[1].revents) {
            std::lock_guard lock(descriptors);
            int fd = accept4(listener, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
            if (fd < 0) {
                if (errno == EAGAIN || errno == EINTR || errno == ECONNABORTED) continue;
                if (errno == EBADF || errno == EINVAL || errno == ENOTSOCK) {
                    failed = true;
                    break;
                }
                // The application is out of descriptors or memory for now. Keep serving open pages.
                resume = Clock::now() + 200ms;
                continue;
            }
            auto pos = std::find(clients.begin(), clients.end(), -1);
            if (pos == clients.end()) {
                dispose(fd);
            } else {
                *pos = fd;
                auto& client = state[static_cast<size_t>(pos - clients.begin())];
                client = Client{};
                client.deadline = Clock::now() + 2s;
            }
        }
    }
}

}  // namespace jetanvil::viz::detail
