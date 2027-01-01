#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <type_traits>

namespace jetanvil::viz {

struct Options {
    int port = 0;
    std::string title = {};
    bool diagnostics = true;
    bool preview = false;
};

enum class PixelFormat { Gray8, BGR8, RGB8, BGRA8, RGBA8 };

// Borrowed for the duration of image(). Stride and accessible size are in bytes.
struct ImageView {
    const unsigned char* data = nullptr;
    std::size_t bytes = 0;
    int width = 0, height = 0;
    std::size_t stride = 0;
    PixelFormat format = PixelFormat::BGR8;
};

// A loopback dashboard. All input text is UTF-8 and copied before the call returns.
// Concurrent publishers are allowed. Finish calls before destroying the session.
class Session final {
    // Text that can be left out. A null pointer leaves it out as well.
    struct Text : std::optional<std::string_view> {
        Text() = default;
        Text(std::nullptr_t) {}
        Text(std::nullopt_t) {}
        Text(const char* text) { if (text) emplace(text); }
        Text(std::string_view text) : optional(text) {}
        Text(const std::string& text) : optional(text) {}
        Text(std::optional<std::string_view> text) : optional(text) {}
    };

public:
    explicit Session(const Options& options) noexcept;
    ~Session();
    Session(const Session&) = delete;
    Session& operator=(const Session&) = delete;

    bool active() const noexcept;
    std::string_view error() const noexcept;
    void close() noexcept;

    // True means a private copy was queued. An idle viewer costs no copies or encodes.
    bool image(ImageView frame) noexcept;
    std::string_view image_error() const noexcept;
    std::uint64_t images_dropped() const noexcept;

    // Omitted fields keep the first accepted metadata. nullptr and nonfinite numbers
    // mark a gap. A rejected sample never replaces the last accepted value.
    template<class T>
    bool value(Text stream, T number, Text unit = {}, Text label = {}) noexcept {
        const auto name = stream.value_or("");
        if constexpr (std::is_same_v<T, std::nullptr_t>) {
            return publish(name, unit, label, Kind::gap, 0, 0);
        } else if constexpr (std::is_integral_v<T>) {
            static_assert(!std::is_same_v<T, bool>, "Publish a number, not a boolean.");
            constexpr std::int64_t limit = 9007199254740991LL;
            if constexpr (std::is_signed_v<T>) {
                if (number < -limit || number > limit) return rejectInteger(name);
            } else if (number > static_cast<std::uint64_t>(limit)) {
                return rejectInteger(name);
            }
            return publish(name, unit, label, Kind::integer, static_cast<std::int64_t>(number), 0);
        } else {
            static_assert(std::is_floating_point_v<T>, "Expected a number or nullptr.");
            return publish(name, unit, label, Kind::real, 0, static_cast<double>(number));
        }
    }

private:
    enum class Kind { gap, integer, real };
    bool publish(std::string_view name, Text unit, Text label, Kind kind,
                 std::int64_t integer, double real) noexcept;
    struct Impl;
    Impl* impl_ = nullptr;
    char failure_[144]{};
    bool rejectInteger(std::string_view name) noexcept;
    void fail(const Options& options, const char* reason) noexcept;
};

}  // namespace jetanvil::viz
