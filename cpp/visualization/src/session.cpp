#include "jetanvil_viz/viz.hpp"
#include "dashboard.hpp"
#include "stream_id.hpp"

#include <algorithm>
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <limits>
#include <poll.h>
#include <pthread.h>
#include <memory>
#include <iterator>
#include <sys/random.h>

namespace jetanvil::viz::detail {

// Reports are bounded and best-effort. Never change the application's signal
// policy or let a closed diagnostics pipe deliver SIGPIPE to the caller.
void report(const char* line) noexcept {
    const int saved = errno;
    pollfd output{STDERR_FILENO, POLLOUT, 0};
    sigset_t pipe, old;
    sigemptyset(&pipe);
    sigaddset(&pipe, SIGPIPE);
    if (poll(&output, 1, 0) == 1 && (output.revents & POLLOUT)
        && !(output.revents & (POLLERR | POLLHUP))
        && pthread_sigmask(SIG_BLOCK, &pipe, &old) == 0) {
        sigset_t pending;
        if (sigpending(&pending) == 0) {
            if (write(STDERR_FILENO, line, std::strlen(line)) < 0 && errno == EPIPE
                && !sigismember(&pending, SIGPIPE) && !sigismember(&old, SIGPIPE)) {
                timespec zero{};
                while (sigtimedwait(&pipe, nullptr, &zero) < 0 && errno == EINTR) {}
            }
        }
        pthread_sigmask(SIG_SETMASK, &old, nullptr);
    }
    errno = saved;
}

// Parent projects may compile the SDK with -ffast-math, which can remove isfinite().
bool finiteNumber(double x) {
    static_assert(sizeof(double) == sizeof(std::uint64_t) && std::numeric_limits<double>::is_iec559);
    std::uint64_t bits;
    std::memcpy(&bits, &x, sizeof bits);
    constexpr std::uint64_t exponent = 0x7ff0000000000000ULL;
    return (bits & exponent) != exponent;
}

static bool validText(std::string_view text, size_t limit) {
    if (text.size() > limit) return false;
    // JsonCpp passes malformed UTF-8 through. Decode before storing any caller text.
    bool shown = false;
    for (size_t i = 0; i < text.size();) {
        unsigned ch = static_cast<unsigned char>(text[i++]);
        if (ch >= 0x80) {
            if (ch < 0xc2 || ch > 0xf4) return false;
            unsigned extra = ch < 0xe0 ? 1 : ch < 0xf0 ? 2 : 3;
            ch &= 0x7fu >> (extra + 1);
            if (i + extra > text.size()) return false;
            for (unsigned n = 0; n < extra; ++n) {
                unsigned byte = static_cast<unsigned char>(text[i++]);
                if ((byte & 0xc0) != 0x80) return false;
                ch = (ch << 6) | (byte & 0x3f);
            }
            if ((extra == 2 && ch < 0x800) || (extra == 3 && ch < 0x10000)
                || (ch >= 0xd800 && ch <= 0xdfff) || ch > 0x10ffff) return false;
        }
        if (ch < 32 || (ch >= 0x7f && ch < 0xa0) || ch == 0xad || ch == 0x61c
            || ch == 0x200b || ch == 0x200e || ch == 0x200f || ch == 0xfeff
            || (ch >= 0x2028 && ch <= 0x202e) || (ch >= 0x2060 && ch <= 0x206f)) return false;
        if (ch != 32 && ch != 0xa0 && ch != 0x1680 && ch != 0x202f && ch != 0x205f
            && ch != 0x3000 && !(ch >= 0x2000 && ch <= 0x200d)
            && !(ch >= 0x300 && ch < 0x370)) shown = true;
    }
    return shown;
}

std::string hex(const unsigned char* data, size_t length) {
    constexpr char digits[] = "0123456789abcdef";
    std::string result;
    result.reserve(2 * length);
    for (size_t i = 0; i < length; ++i) {
        result += digits[data[i] >> 4];
        result += digits[data[i] & 15];
    }
    return result;
}

namespace {
std::string streamId(std::string_view name) {
    if (name.size() <= 64 && name.front() >= 'a' && name.front() <= 'z'
        && name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-") == name.npos)
        return std::string(name);
    return hashedId(name);
}

std::string executableName() {
    char path[4096];
    auto n = readlink("/proc/self/exe", path, sizeof path);
    if (n <= 0 || n == sizeof path) return {};
    std::string_view name(path, static_cast<size_t>(n));
    name.remove_prefix(name.rfind('/') + 1);
    return validText(name, 128) ? std::string(name) : std::string{};
}

}  // namespace

void Stream::update(Point point, std::int64_t elapsed) {
    if (!history.empty() && history.back().ms / 200 == point.ms / 200) {
        point.gap |= history.back().gap;
        history.back() = point;
    } else {
        history.push_back(point);
        if (history.size() > 300) history.pop_front();
    }
    us = elapsed;
    ++seq;
}

const char* Dashboard::publish(std::string_view name, std::optional<std::string_view> unit,
                               std::optional<std::string_view> label, Number value) {
    using namespace std::chrono;
    constexpr auto badName = "Use visible text up to 128 UTF-8 bytes as the name, without control characters.";
    constexpr auto badText = "Use visible text, up to 128 UTF-8 bytes for the label and 32 for the unit.";
    if (name.empty() || name.size() > 128) return badName;
    if ((unit && unit->size() > 32) || (label && label->size() > 128)) return badText;
    std::lock_guard lock(mutex);
    auto it = std::find_if(streams.begin(), streams.end(), [=](const Stream& s) { return s.name == name; });
    if (it == streams.end()) {
        if (!validText(name, 128)) return badName;
        if ((label && !validText(*label, 128)) || (unit && !unit->empty() && !validText(*unit, 32))) return badText;
        if (streams.size() >= 64) return full;
        if (preview.enabled && streams.size() >= 63) return fullPreview;
        auto id = preview.enabled && name == "video" ? hashedId(name) : streamId(name);
        if (id.empty() || std::any_of(streams.begin(), streams.end(),
                [&](const Stream& s) { return s.id == id; })) return "Choose another name.";
        streams.push_back({id, std::string(name), std::string(unit.value_or("")),
                           std::string(label.value_or(name)), -1, 0, {}});
        it = std::prev(streams.end());
    } else if ((unit && it->unit != *unit) || (label && it->label != *label)) {
        return "Keep the first label and unit, or use another name.";
    }
    const auto now = Clock::now();
    it->update({duration_cast<milliseconds>(now.time_since_epoch()).count(), value, value.index() == 0},
               duration_cast<microseconds>(now - started).count());
    return nullptr;
}

}  // namespace jetanvil::viz::detail

namespace jetanvil::viz {

struct Session::Impl {
    detail::Dashboard dashboard;
    detail::Server server{dashboard};
    bool diagnostics = true;
    std::mutex warningMutex;
    std::vector<std::string> warned;
    std::atomic<bool> imageReported{false};

    void rejectImage(const char* reason) noexcept {
        if (!diagnostics || !*reason || imageReported.exchange(true)) return;
        char line[256];
        std::snprintf(line, sizeof line, "JetAnvil dashboard on port %d ignored an image. %s\n",
                      dashboard.port, reason);
        detail::report(line);
    }

    bool reject(std::string_view name, const char* reason) noexcept {
        if (!diagnostics) return false;
        try {
            if (!detail::validText(name, 128)) name = {};
            // A name per frame would fill the terminal, so mention a full page once.
            const std::string_view key = (reason == detail::full || reason == detail::fullPreview) ? "\n" : name;
            {
                std::lock_guard guard(warningMutex);
                if (warned.size() >= 65 || std::find(warned.begin(), warned.end(), key) != warned.end())
                    return false;
                warned.emplace_back(key);
            }
            if (name.empty()) name = "an invalid name";
            char line[384];
            std::snprintf(line, sizeof line, "JetAnvil dashboard on port %d ignored %.*s. %s\n",
                          dashboard.port, static_cast<int>(name.size()), name.data(), reason);
            detail::report(line);
        } catch (...) {}
        return false;
    }
};

void Session::fail(const Options& options, const char* reason) noexcept {
    std::snprintf(failure_, sizeof failure_, "JetAnvil dashboard on port %d. %s", options.port, reason);
    if (options.diagnostics) {
        char line[sizeof failure_ + 2];
        std::snprintf(line, sizeof line, "%s\n", failure_);
        detail::report(line);
    }
}

Session::Session(const Options& options) noexcept {
    try {
        if (options.port < 1024 || options.port > 65535) {
            fail(options, "Choose a device port from 1024 to 65535.");
            return;
        }
        if (!options.title.empty() && !detail::validText(options.title, 128)) {
            fail(options, "Choose a visible title up to 128 UTF-8 bytes.");
            return;
        }
        auto state = std::make_unique<Impl>();
        unsigned char bytes[16];
        if (getrandom(bytes, sizeof bytes, GRND_NONBLOCK) != sizeof bytes) {
            fail(options, "Cannot create a dashboard session ID.");
            return;
        }
        auto& data = state->dashboard;
        state->diagnostics = options.diagnostics;
        data.port = options.port;
        data.preview.enabled = options.preview;
        data.session = detail::hex(bytes, sizeof bytes);
        data.title = options.title.empty() ? detail::executableName() : std::string(options.title);
        if (auto problem = data.controls.setup(options); !problem.empty()) {
            fail(options, problem.c_str());
            return;
        }
        data.streams.reserve(64);
        if (const char* problem = state->server.start()) {
            fail(options, problem);
            return;
        }
        impl_ = state.release();
    } catch (...) {
        fail(options, "Cannot start the dashboard.");
    }
}

Session::~Session() {
    // A fork child has no copy of the worker. Its inherited mutexes may be locked.
    if (impl_ && impl_->server.owner()) {
        close();
        delete impl_;
    }
}

bool Session::active() const noexcept {
    return impl_ && impl_->server.owner() && impl_->server.running;
}

std::string_view Session::error() const noexcept {
    if (impl_ && !impl_->server.owner()) return "Dashboard belongs to the parent process.";
    if (impl_ && impl_->server.failed) return "Dashboard stopped after an I/O error.";
    return failure_;
}

void Session::close() noexcept {
    if (impl_ && impl_->server.owner()) impl_->server.stop();
}

bool Session::image(ImageView frame) noexcept {
    if (!active()) return false;
    auto& preview = impl_->dashboard.preview;
    if (preview.offer(frame)) return true;
    impl_->rejectImage(preview.error.load());
    return false;
}

std::string_view Session::image_error() const noexcept {
    if (!impl_ || !impl_->server.owner()) return error();
    return impl_->dashboard.preview.error.load();
}

std::uint64_t Session::images_dropped() const noexcept {
    return impl_ && impl_->server.owner() ? impl_->dashboard.preview.dropped.load() : 0;
}

std::string_view Session::write_key() const noexcept {
    return active() ? impl_->dashboard.controls.key() : std::string_view{};
}

std::string Session::parameter_error() const {
    if (!active()) return {};
    return impl_->dashboard.controls.error();
}

PollResult Session::dispatch(void* context, bool (*call)(void*, std::string_view, const Setting&)) {
    if (!active()) return PollResult::Idle;
    return impl_->dashboard.controls.dispatch(context, call);
}

bool Session::rejectInteger(std::string_view name) noexcept {
    return active() && impl_->reject(name, "Use an integer between -9007199254740991 and 9007199254740991.");
}

bool Session::publish(std::string_view name, Text unit, Text label, Kind kind,
                      std::int64_t integer, double real) noexcept {
    if (!active()) return false;
    detail::Number number;
    if (kind == Kind::integer) number = integer;
    if (kind == Kind::real && detail::finiteNumber(real)) number = real;
    try {
        const char* reason = impl_->dashboard.publish(name, unit, label, number);
        return !reason || impl_->reject(name, reason);
    } catch (...) {
        return impl_->reject(name, "Cannot store this sample.");
    }
}

}  // namespace jetanvil::viz
