// Synthetic comm_node role. Count loopback frame numbers without any serial hardware.
#include <jetanvil_viz/viz.hpp>

#include <cerrno>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <iostream>
#include <netinet/in.h>
#include <poll.h>
#include <string_view>
#include <sys/socket.h>
#include <unistd.h>

int main(int argc, char** argv) {
    int port = 5101;
    if (argc == 3 && std::string_view(argv[1]) == "--port") {
        std::string_view input(argv[2]);
        auto end = input.data() + input.size();
        auto result = std::from_chars(input.data(), end, port);
        if (result.ec != std::errc{} || result.ptr != end) return 2;
    } else if (argc != 1) {
        std::cerr << "Usage: receiver [--port 5101]\n";
        return 2;
    }
    jetanvil::viz::Session dashboard({port, "comm_node"});
    if (!dashboard.active()) return 1;
    int udp = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = htons(port);
    if (udp < 0 || bind(udp, reinterpret_cast<sockaddr*>(&address), sizeof address)) {
        std::perror("Cannot open the loopback receiver");
        return 1;
    }

    using Clock = std::chrono::steady_clock;
    auto next = Clock::now();
    std::uint64_t received = 0, last = 0;
    while (dashboard.active()) {
        auto now = Clock::now();
        if (now >= next) {
            dashboard.value("received", received, {}, "Messages received");
            dashboard.value("last", last, {}, "Latest frame number");
            next = now + std::chrono::milliseconds(100);
        }
        pollfd fd{udp, POLLIN, 0};
        int ready = poll(&fd, 1, 100);
        if (!ready || (ready < 0 && errno == EINTR)) continue;
        if (ready < 0 || !(fd.revents & POLLIN)) break;
        unsigned char bytes[9];  // Leave space to detect oversized datagrams.
        sockaddr_in peer{};
        socklen_t size = sizeof peer;
        auto count = recvfrom(udp, bytes, sizeof bytes, 0, reinterpret_cast<sockaddr*>(&peer), &size);
        if (count != 8 || peer.sin_addr.s_addr != htonl(INADDR_LOOPBACK)) continue;
        std::uint64_t number = 0;
        for (int i = 0; i < 8; ++i) number = (number << 8) | bytes[i];
        if (number && number <= 9007199254740991ULL) {
            ++received;
            last = number;
        }
    }
    close(udp);
    std::cerr << "Receiver stopped. " << dashboard.error() << '\n';
    return 1;
}
