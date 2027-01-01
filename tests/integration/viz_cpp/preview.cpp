#include <jetanvil_viz/viz.hpp>
#include <algorithm>
#include <cassert>
#include <iostream>
#include <limits>
#include <random>
#include <vector>

using namespace jetanvil::viz;

int main(int argc, char** argv) {
    assert(argc == 2 || argc == 3);
    const int port = std::stoi(argv[1]);
    {
        Session off({port, "off", false});
        assert(off.active() && !off.image({}) && off.image_error().empty());
    }
    Session view({port, "C++ preview", argc == 3, true});
    assert(view.active() && view.value("video", 0));
    for (int i = 1; i < 63; ++i) assert(view.value("s" + std::to_string(i), i));
    assert(!view.value("extra", 64));
    std::cout << "started" << std::endl;
    int tick = 0;
    std::vector<unsigned char> pixels;
    int width = 0, height = 0;
    for (std::string name; std::cin >> name;) {
        if (name == "status") {
            std::cout << view.images_dropped() << " " << view.image_error() << std::endl;
            continue;
        }
        if (name == "tick") {
            assert(view.value("video", ++tick));
            std::cout << tick << std::endl;
            continue;
        }
        ImageView input;
        if (name == "noise" || name == "large") {
            width = name == "noise" ? 3840 : 2560;
            height = name == "noise" ? 2160 : 1440;
            pixels.resize(static_cast<std::size_t>(width * height * 3));
            std::mt19937 random(42);
            for (auto& byte : pixels) byte = static_cast<unsigned char>(random());
            std::cout << "prepared" << std::endl;
            continue;
        }
        if (name == "send") {
            input = {pixels.data(), pixels.size(), width, height,
                     static_cast<std::size_t>(width * 3), PixelFormat::RGB8};
        } else {
            const bool gray = name == "gray";
            const bool rgb = name == "rgb" || name == "rgba";
            const auto count = gray ? 1u : name == "rgba" || name == "bgra" ? 4u : 3u;
            const auto stride = 17 * count + 11;
            pixels.assign(stride * 12 + 17 * count, 0);
            for (unsigned y = 0; y < 13; ++y)
                for (unsigned x = 0; x < 17; ++x) {
                    auto* p = &pixels[y * stride + x * count];
                    p[0] = gray ? 123 : rgb ? 241 : 8;
                    if (gray) continue;
                    p[1] = 50;
                    p[2] = rgb ? 8 : 241;
                }
            input = {pixels.data(), pixels.size(), 17, 13, stride, PixelFormat::BGR8};
            if (gray) input.format = PixelFormat::Gray8;
            if (name == "rgb") input.format = PixelFormat::RGB8;
            if (name == "rgba") input.format = PixelFormat::RGBA8;
            if (name == "bgra") input.format = PixelFormat::BGRA8;
            if (name == "short") --input.bytes;
            if (name == "huge") input.stride = std::numeric_limits<std::size_t>::max();
            if (name == "zero") input.stride = 0;
            if (name == "invalid") input.format = static_cast<PixelFormat>(99);
            if (name == "wide") input.width = 4097;
            if (name == "area") input.width = input.height = 3000;
            if (name == "null") input.data = nullptr;
        }
        bool accepted = view.image(input);
        if (accepted) std::fill(pixels.begin(), pixels.end(), 0);
        std::cout << (accepted ? "yes" : "no") << std::endl;
    }
    view.close();
    assert(!view.image({}));
}
