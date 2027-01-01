// Synthetic Autoaim_2026 role. No camera, video decoder or graphics display is needed.
#include <jetanvil_viz/viz.hpp>

#include <algorithm>
#include <charconv>
#include <chrono>
#include <cstdio>
#include <netinet/in.h>
#include <string_view>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace viz = jetanvil::viz;
using namespace std::chrono_literals;

namespace {
constexpr int width = 480, height = 270;

bool portNumber(std::string_view text, int& port) {
    auto end = text.data() + text.size();
    auto result = std::from_chars(text.data(), end, port);
    return result.ec == std::errc{} && result.ptr == end && port >= 1024 && port <= 65535;
}

// Repeat the same 60 positions as the sample clip. Gain only changes the display.
void draw(std::vector<unsigned char>& pixels, std::uint64_t sequence, double gain) {
    int center = 36 + 7 * static_cast<int>((sequence - 1) % 60);
    auto scaled = [gain](int value) { return static_cast<unsigned char>(std::min(value * gain, 255.0)); };
    auto out = pixels.begin();
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            int dx = x - center, dy = y - 132;
            bool dot = dx * dx + dy * dy <= 26 * 26;
            bool line = x >= 36 && x <= 449 && y >= 235 && y < 239;
            bool lit = dot || (line && x <= center);
            int shade = line ? 48 : (x % 40 == 0 || y % 40 == 0) ? 12 : 0;
            *out++ = scaled(lit ? 53 : 24 + shade);
            *out++ = scaled(lit ? 218 : 40 + shade);
            *out++ = scaled(lit ? 120 : 64 + shade);
        }
    }
}
}  // namespace

int main(int argc, char** argv) {
    int port = 5100, receiver = 5101;
    bool controls = false;
    for (int i = 1; i < argc; ++i) {
        std::string_view arg(argv[i]);
        if (arg == "--controls")
            controls = true;
        else if ((arg == "--port" || arg == "--receiver") && i + 1 < argc &&
                 portNumber(argv[++i], arg == "--port" ? port : receiver))
            continue;
        else {
            std::fputs("Usage: replay [--port 5100] [--receiver 5101] [--controls]\n", stderr);
            return 2;
        }
    }
    if (port == receiver) {
        std::fputs("Choose a separate port for the receiver.\n", stderr);
        return 2;
    }

    double gain = 1.0;
    viz::Options options{port, "Autoaim_2026"};
    options.preview = true;
    if (controls) options.parameters = {viz::Parameter::real("gain", gain, 0.25, 2.0)};
    viz::Session dashboard(options);
    if (!dashboard.active()) return 1;

    int udp = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    if (udp < 0) {
        std::perror("Cannot open the loopback sender");
        return 1;
    }
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = htons(receiver);

    std::vector<unsigned char> pixels(width * height * 3);
    std::uint64_t sequence = 0;
    while (dashboard.active()) {
        auto next = std::chrono::steady_clock::now() + 100ms;
        dashboard.poll([&](std::string_view name, const viz::Setting& value) {
            if (name != "gain") return false;
            gain = std::get<double>(value);
            return true;
        });
        ++sequence;
        draw(pixels, sequence, gain);
        dashboard.image({pixels.data(), pixels.size(), width, height, width * 3, viz::PixelFormat::RGB8});
        dashboard.value("sequence", sequence, {}, "Synthetic frame");
        dashboard.value("gain", gain, "×", "Display gain");

        // Send only the sequence number, in network byte order.
        unsigned char bytes[8];
        for (int i = 0; i < 8; ++i)
            bytes[7 - i] = static_cast<unsigned char>(sequence >> (8 * i));
        if (sendto(udp, bytes, sizeof bytes, 0, reinterpret_cast<sockaddr*>(&address), sizeof address) < 0) {
            std::perror("Cannot send the frame number");
            close(udp);
            return 1;
        }
        std::this_thread::sleep_until(next);
    }
    close(udp);
    std::fputs("Replay dashboard stopped.\n", stderr);
    return 1;
}
