#include <jetanvil_viz/viz.hpp>
#include "../sdk/src/dashboard.hpp"

#include <algorithm>
#include <array>
#include <cerrno>
#include <cassert>
#include <csignal>
#include <cstdlib>
#include <fcntl.h>
#include <limits>
#include <poll.h>
#include <sys/resource.h>
#include <sys/eventfd.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <random>
#include <sys/wait.h>

using jetanvil::viz::Session;
namespace detail = jetanvil::viz::detail;

void history() {
    detail::Stream s{};
    s.update({10, 1.0, false}, 1);
    s.update({11, {}, true}, 2);
    s.update({12, 2.0, false}, 3);
    assert(s.history.size() == 1 && s.history[0].gap);
    assert(std::get<double>(s.history[0].value) == 2.0);
    for (int i = 1; i <= 300; ++i) s.update({200 * i, 1.0, false}, i + 3);
    assert(s.history.size() == 300 && s.history.front().ms == 200);

    detail::Dashboard data{};
    data.port = 5101;
    data.session.assign(32, '0');
    assert(!data.publish("fps", {}, {}, 49.0));
    auto& point = data.streams[0].history.front();
    point.ms -= 60000;
    auto response = detail::respond(data, "GET /api/snapshot?session=" + data.session
        + "&history=fps HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert(response.data.find("\"fps\":[]") != std::string::npos);
    assert(response.data.find("\"value\":49") != std::string::npos);

    // Mutate a valid request, including NUL bytes and truncation at arbitrary offsets.
    std::mt19937 gen(37);
    for (int i = 0; i < 4000; ++i) {
        std::string line = "GET /api/snapshot HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
        for (int j = 0; j <= i % 8; ++j) line[gen() % line.size()] = static_cast<char>(gen());
        if (i % 3 == 0) line.resize(gen() % line.size());
        assert(!detail::respond(data, line).data.empty());
    }
}

void previewLifecycle() {
    using namespace std::chrono_literals;
    detail::Clock::time_point next{};
    int accepted = 0;
    for (auto t = 0ms; t < 10s; t += 33ms) {
        auto now = detail::Clock::time_point{} + t;
        if (now < next) continue;
        next = detail::Preview::nextFrame(next, now);
        assert(next >= now + 50ms);
        ++accepted;
    }
    assert(accepted == 100);
    const auto later = next + 3s;
    assert(detail::Preview::nextFrame(next, later) == later + 100ms);

    detail::Preview channel;
    channel.enabled = true;
    int wake = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
    assert(wake >= 0);
    channel.start(wake);
    std::weak_ptr<const detail::Frame> old;
    {
        detail::Pull waiting(channel, 1, false);
        {
            detail::Pull first(channel, -1, true);
            detail::Pull third(channel, -1, false);
            assert(first.admitted && waiting.admitted && third.admitted);
            assert(!detail::Pull(channel, 1, false).admitted);
            unsigned char gray = 123;
            assert(channel.offer({&gray, 1, 1, 1, 1, jetanvil::viz::PixelFormat::Gray8}));
            pollfd fd{wake, POLLIN, 0};
            assert(poll(&fd, 1, 2000) == 1);
            assert(first.ready(false) && first.frame && third.ready(false) && third.frame == first.frame);
            old = first.frame;
        }
        // Cancel the last waiter during the previous request's 250 ms follow-up window.
        std::this_thread::sleep_for(50ms);
        assert(!waiting.ready(false));
    }
    for (int i = 0; i < 200 && !old.expired(); ++i) std::this_thread::sleep_for(10ms);
    assert(old.expired());
    channel.stop();
    close(wake);
}

void forkAndRebind(int port) {
    Session view({port, "fork test", true, true});
    assert(view.active());
    Session conflict({port});
    assert(!conflict.active() && conflict.error().find("already") != std::string_view::npos);
    assert(!conflict.value("x", 1));
    // Hold a duplicate just as a child that has not yet been scheduled would.
    int duplicate = -1;
    for (int fd = 0; fd < 1024; ++fd) {
        sockaddr_in addr{};
        socklen_t len = sizeof addr;
        if (getsockname(fd, reinterpret_cast<sockaddr*>(&addr), &len) == 0
            && addr.sin_family == AF_INET && ntohs(addr.sin_port) == port) {
            duplicate = dup(fd);
            break;
        }
    }
    assert(duplicate >= 0);
    int gate[2];
    assert(pipe(gate) == 0);
    auto child = fork();
    assert(child >= 0);
    if (!child) {
        close(duplicate);
        close(gate[1]);
        char byte;
        if (read(gate[0], &byte, 1) != 1 || view.active() || view.value("x", 1) || view.image({})) _exit(2);
        view.~Session();
        _exit(0);
    }
    close(gate[0]);
    view.close();
    view.close();
    assert(!view.active() && !view.value("fps", 1));
    Session samePort({port});
    assert(samePort.active());  // The child is still alive.
    close(duplicate);
    assert(write(gate[1], "x", 1) == 1);
    close(gate[1]);
    int status;
    assert(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0);
}

void temporaryShortage(Session& view, int port) {
    rlimit old{};
    assert(getrlimit(RLIMIT_NOFILE, &old) == 0);
    rlimit limits{std::min<rlim_t>(64, old.rlim_cur), old.rlim_max};
    assert(setrlimit(RLIMIT_NOFILE, &limits) == 0);
    int client = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    assert(client >= 0);
    std::vector<int> held;
    for (int fd; (fd = open("/dev/null", O_RDONLY)) >= 0;) held.push_back(fd);
    assert(errno == EMFILE);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = htons(static_cast<std::uint16_t>(port));
    assert(connect(client, reinterpret_cast<sockaddr*>(&address), sizeof address) == 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    for (int fd : held) close(fd);
    assert(setrlimit(RLIMIT_NOFILE, &old) == 0);
    assert(view.active() && view.value("fps", 3));
    constexpr char query[] = "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n";
    assert(send(client, query, sizeof query - 1, MSG_NOSIGNAL) == sizeof query - 1);
    pollfd fd{client, POLLIN, 0};
    assert(poll(&fd, 1, 3000) == 1);
    char reply[12]{};
    assert(recv(client, reply, sizeof reply, MSG_WAITALL) == sizeof reply);
    assert(std::string_view(reply, sizeof reply) == "HTTP/1.1 200");
    close(client);
}

int main(int argc, char** argv) {
    assert(argc == 2);
    int port = std::stoi(argv[1]);
    history();
    previewLifecycle();
    forkAndRebind(port);

    sigset_t before, after;
    pthread_sigmask(SIG_SETMASK, nullptr, &before);
    jetanvil::viz::Options options{port, std::string("Receiver ") + "near the window on the fourth desk"};
    Session view(options);
    pthread_sigmask(SIG_SETMASK, nullptr, &after);
    for (int n = 1; n < NSIG; ++n)
        assert(sigismember(&before, n) == sigismember(&after, n));
    assert(view.active() && view.error().empty());
    temporaryShortage(view, port);
    const char* omitted = nullptr;
    assert(view.value("changed", 1, nullptr, "Counter"));
    assert(view.value("changed", 2, omitted, nullptr));
    assert(!view.value("changed", 3, "m"));
    assert(!view.value("changed", 4, {}, "Other"));
    assert(!view.value(omitted, 1));
    assert(!Session({1023}).active() && !Session({65536}).active());
    assert(!view.value("bad\xc0\x80", 5) && !view.value("name", 0, "\xed\xa0\x80"));
    assert(!view.value("x", 0, {}, "\xf4\x90\x80\x80"));
    assert(!view.value("x", std::numeric_limits<std::uint64_t>::max()));
    assert(view.value("x", 1.0f, "Hz", "频率"));
    assert(!view.value("x", 1, {}, "Changed"));
    std::array<std::thread, 4> threads;
    for (auto& thread : threads) thread = std::thread([&] {
        for (unsigned i = 0; i < 5000; ++i) assert(view.value("x", i));
    });
    for (auto& thread : threads) thread.join();
    std::exit(0);  // Deliberately bypass automatic destructors with the worker live.
}
