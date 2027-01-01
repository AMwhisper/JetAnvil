#include "preview.hpp"
#include <algorithm>
#include <cerrno>
#include <cstring>
#include <limits>
#include <unistd.h>

namespace jetanvil::viz::detail {
using namespace std::chrono_literals;

namespace {
int channels(PixelFormat format) {
    switch (format) {
        case PixelFormat::Gray8: return 1;
        case PixelFormat::RGB8:
        case PixelFormat::BGR8: return 3;
        case PixelFormat::BGRA8:
        case PixelFormat::RGBA8: return 4;
    }
    return 0;
}
}  // namespace

void Preview::start(int wake) noexcept {
    if (!enabled) return;
    try {
        worker = std::thread([this, wake] {
            try {
                encode(wake);
            } catch (...) {
                error = "Preview encoder stopped. Restart the dashboard.";
                ended = true;
                std::uint64_t one = 1;
                while (write(wake, &one, sizeof one) < 0 && errno == EINTR) {}
            }
        });
    } catch (...) {
        error = "Cannot start the preview encoder.";
        ended = true;
    }
}

void Preview::stop() noexcept {
    if (!enabled) return;
    {
        std::lock_guard lock(mutex);
        ended = true;
        ++generation;
        pending = {};
        latest.reset();
        available.notify_one();
    }
    if (worker.joinable()) worker.join();
}

// All demand transitions hold mutex. Do not deliver a late encode to a new subscription.
bool Preview::wanted(Clock::time_point now) {
    if (waiting || now < until) return true;
    if (subscribed) {
        subscribed = false;
        until = {};
        ++generation;
        latest.reset();
        pending = {};
    }
    return false;
}

Pull::Pull(Preview& source, std::int64_t cursor, bool early)
    : channel(source), after(cursor), soon(early) {
    std::lock_guard lock(channel.mutex);
    if (channel.slots >= 3) return;
    channel.wanted(Preview::Clock::now());
    channel.subscribed = true;
    ++channel.slots;
    ++channel.waiting;
    admitted = waiting = true;
}

Pull::~Pull() {
    if (!admitted) return;
    std::lock_guard lock(channel.mutex);
    --channel.slots;
    if (waiting) {
        --channel.waiting;
        channel.wanted(Preview::Clock::now());
        // The last pull may have interrupted a timed wait for the previous viewer's grace period.
        channel.available.notify_one();
    }
}

bool Pull::ready(bool timeout) {
    std::lock_guard lock(channel.mutex);
    const auto now = Preview::Clock::now();
    if (!channel.ended && channel.latest && channel.latest->sequence > after)
        frame = channel.latest;
    else if (!timeout && !channel.ended)
        return false;
    waiting = false;
    --channel.waiting;
    if (frame && soon) channel.until = now + 250ms;
    channel.wanted(now);
    channel.available.notify_one();
    return true;
}

Preview::Clock::time_point Preview::nextFrame(Clock::time_point planned, Clock::time_point now) {
    // Preserve the 100 ms cadence across camera jitter (3 x 33 ms is just too early).
    // Limit catch-up to half a period and discard any backlog after a pause.
    if (planned == Clock::time_point{} || now - planned >= 100ms) return now + 100ms;
    return std::max(planned + 100ms, now + 50ms);
}

bool Preview::offer(ImageView view) noexcept {
    if (!enabled || ended) return false;
    const auto count = channels(view.format);
    std::unique_lock lock(mutex);
    const auto now = Clock::now();
    if (ended || copying || now < next || !wanted(now)) return false;
    if (!count || !view.data || view.width < 1 || view.width > 4096 || view.height < 1 ||
        view.height > 4096 || view.width * view.height > 3840 * 2160) {
        error = "Expected an 8-bit gray, BGR, RGB, BGRA or RGBA image within the size limit.";
        return false;
    }
    const auto row = static_cast<std::size_t>(view.width * count);
    const auto rows = static_cast<std::size_t>(view.height);
    if (view.stride < row || view.bytes < row || rows - 1 > (view.bytes - row) / view.stride ||
        view.bytes > static_cast<std::size_t>(std::numeric_limits<std::ptrdiff_t>::max())) {
        error = "Check the image stride and accessible byte count.";
        return false;
    }
    // Reuse the waiting buffer. The encoder can hold one other raw frame.
    if (pending.sequence >= 0) ++dropped;
    Picture copy = std::move(pending);
    pending = {};
    copy.generation = generation.load();
    copying = true;
    lock.unlock();
    try {
        if (copy.capacity < row * rows) {
            copy.pixels.reset();
            copy.capacity = row * rows;
            copy.pixels.reset(new unsigned char[copy.capacity]);
        }
        for (std::size_t y = 0; y < rows; ++y)
            std::memcpy(copy.pixels.get() + y * row, view.data + y * view.stride, row);
    } catch (...) {
        lock.lock();
        copying = false;
        error = "Cannot copy the preview image.";
        return false;
    }
    lock.lock();
    copying = false;
    if (ended || copy.generation != generation || !wanted(Clock::now())) return false;
    copy.width = view.width;
    copy.height = view.height;
    copy.channels = count;
    copy.rgb = view.format == PixelFormat::RGB8 || view.format == PixelFormat::RGBA8;
    copy.sequence = sequence++;
    pending = std::move(copy);
    next = nextFrame(next, now);
    available.notify_one();
    return true;
}

void Preview::encode(int wake) {
    std::unique_lock lock(mutex);
    while (!ended) {
        const auto now = Clock::now();
        if (!wanted(now) || pending.sequence < 0) {
            if (!waiting && now < until) {
                const auto expiry = until;
                available.wait_until(lock, expiry);
            } else available.wait(lock);
            continue;
        }
        Picture input = std::move(pending);
        pending = {};
        lock.unlock();
        auto jpeg = encodeJpeg(input, generation);
        lock.lock();
        if (ended || generation != input.generation || !wanted(Clock::now())) continue;
        const auto sequenceId = input.sequence;
        if (!copying && pending.sequence < 0) {
            pending = std::move(input);
            pending.sequence = -1;
        }
        if (jpeg.empty()) {
            ++dropped;
            error = "JPEG exceeds 4 MiB. Reduce the image size.";
            continue;
        }
        latest = std::make_shared<Frame>(Frame{sequenceId, std::move(jpeg)});
        error = "";
        std::uint64_t one = 1;
        while (write(wake, &one, sizeof one) < 0 && errno == EINTR) {}
    }
}

}  // namespace jetanvil::viz::detail
