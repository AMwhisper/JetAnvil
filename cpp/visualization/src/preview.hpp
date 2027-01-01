#pragma once
#include "jetanvil_viz/viz.hpp"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <thread>

namespace jetanvil::viz::detail {

struct Picture {
    std::unique_ptr<unsigned char[]> pixels;
    std::size_t capacity = 0;
    int width = 0, height = 0, channels = 0;
    bool rgb = false;
    std::int64_t sequence = -1;
    std::uint64_t generation = 0;
};

struct Frame {
    std::int64_t sequence;
    std::string jpeg;
};

std::string encodeJpeg(const Picture& frame, const std::atomic<std::uint64_t>& generation);

class Preview {
public:
    bool enabled = false;
    std::atomic<bool> ended{false};
    std::atomic<const char*> error{""};
    std::atomic<std::uint64_t> dropped{0};

    void start(int wake) noexcept;
    void stop() noexcept;
    bool offer(ImageView frame) noexcept;
    using Clock = std::chrono::steady_clock;
    static Clock::time_point nextFrame(Clock::time_point planned, Clock::time_point now);

private:
    friend class Pull;
    unsigned slots = 0, waiting = 0;
    Clock::time_point until{}, next{};
    std::mutex mutex;
    std::condition_variable available;
    std::thread worker;
    std::atomic<std::uint64_t> generation{0};
    std::int64_t sequence = 0;
    bool copying = false, subscribed = false;
    Picture pending;
    std::shared_ptr<const Frame> latest;

    bool wanted(Clock::time_point now);
    void encode(int wake);
};

// The socket holds its slot through the last byte. Only a waiting reader requests new work.
class Pull {
public:
    Pull(Preview& channel, std::int64_t after, bool soon);
    ~Pull();
    Pull(const Pull&) = delete;
    Pull& operator=(const Pull&) = delete;

    bool admitted = false;
    std::shared_ptr<const Frame> frame;
    bool ready(bool timeout);
    bool ended() const { return channel.ended; }

private:
    Preview& channel;
    std::int64_t after;
    bool soon;
    bool waiting = false;
};

}  // namespace jetanvil::viz::detail
