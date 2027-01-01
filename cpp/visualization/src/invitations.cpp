#include "dashboard.hpp"
#include "fields.hpp"

#include <charconv>
#include <cstdio>
#include <cstdlib>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/un.h>

namespace jetanvil::viz::detail {
namespace {

// The launching Runner can be above a shell or an application launcher. A recycled PID is insufficient.
bool ancestor(int runner) {
    int current = getppid();
    for (int depth = 0; depth < 128; ++depth) {
        if (current == runner) return true;
        if (current <= 1) return false;
        char path[48], data[4096];
        std::snprintf(path, sizeof path, "/proc/%d/stat", current);
        int fd = open(path, O_RDONLY | O_CLOEXEC);
        if (fd < 0) return false;
        auto count = read(fd, data, sizeof data);
        close(fd);
        if (count <= 0 || static_cast<std::size_t>(count) == sizeof data || data[count - 1] != '\n')
            return false;
        // The executable name in parentheses may itself contain ')' or a newline.
        const std::string_view line(data, static_cast<std::size_t>(count));
        auto at = line.rfind(')');
        if (at == line.npos || at + 4 >= line.size()) return false;
        auto end = line.data() + line.size();
        auto parent = std::from_chars(line.data() + at + 4, end, current);
        if (parent.ec != std::errc{} || parent.ptr == end || *parent.ptr != ' ') return false;
    }
    return false;
}

}  // namespace

void Server::openInvitations() noexcept {
    if (!dashboard.controls.enabled()) return;
    if (const char* value = std::getenv("JETANVIL_VIZ_RUNNER_PID")) {
        const auto end = value + std::char_traits<char>::length(value);
        auto parsed = std::from_chars(value, end, runner);
        if (parsed.ec != std::errc{} || parsed.ptr != end || runner <= 0 || *value == '0') return;
    }

    // Linux abstract addresses need no filesystem cleanup. A process can own several dashboards.
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    auto length = std::snprintf(addr.sun_path + 1, sizeof addr.sun_path - 1,
                                "jetanvil-viz-v1-%d-%d", pid, dashboard.port);
    if (length < 1 || static_cast<std::size_t>(length) >= sizeof addr.sun_path - 1) return;
    auto size = static_cast<socklen_t>(offsetof(sockaddr_un, sun_path) + 1 + static_cast<std::size_t>(length));
    int fd = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0) return;
    if (bind(fd, reinterpret_cast<sockaddr*>(&addr), size) || listen(fd, 4)) {
        close(fd);
        return;
    }
    invitations = fd;
}

// Reject unrelated peers immediately, before an idle connection can delay the Runner.
int Server::inviter() const noexcept {
    ucred peer{};
    socklen_t size = sizeof peer;
    if (getsockopt(issuer, SOL_SOCKET, SO_PEERCRED, &peer, &size) || size != sizeof peer
        || peer.uid != geteuid() || peer.pid <= 0 || (runner && peer.pid != runner))
        return 0;
    return peer.pid;
}

void Server::answerInvitation() {
    // Read the process tree outside the descriptor lock, only when a packet is ready.
    int caller = inviter();
    if (!caller || (runner && !ancestor(runner))) return;

    // A single packet. Reject truncated input and ancillary data, including file descriptors.
    char bytes[512];
    iovec buffer{bytes, sizeof bytes};
    msghdr message{};
    message.msg_iov = &buffer;
    message.msg_iovlen = 1;
    auto count = recvmsg(issuer, &message, MSG_DONTWAIT);
    if (count <= 0 || message.msg_flags & (MSG_TRUNC | MSG_CTRUNC)) return;
    Json::Value request;
    if (!readFields({bytes, static_cast<std::size_t>(count)}, request)) return;
    const auto& data = request;
    if (data["pid"].type() != Json::intValue || data["pid"].asInt64() != caller
        || data["port"].type() != Json::intValue || data["port"].asInt64() != dashboard.port
        || data.size() != (data.isMember("cancel") ? 3u : 2u)) return;
    if (data.isMember("cancel")) {
        if (!data["cancel"].isString()) return;
        const auto value = data["cancel"].asString();
        if (value.size() != 64 || value.find_first_not_of("0123456789abcdef") != value.npos) return;
    }
    Json::Value reply(Json::objectValue);
    dashboard.controls.invite(data, reply);
    if (reply.isMember("ticket")) reply["session"] = dashboard.session;
    Json::StreamWriterBuilder writer;
    writer["indentation"] = "";
    auto body = Json::writeString(writer, reply);
    send(issuer, body.data(), body.size(), MSG_NOSIGNAL | MSG_DONTWAIT);
}

}  // namespace jetanvil::viz::detail
