#pragma once
#include "jetanvil_viz/viz.hpp"
#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <optional>

namespace Json { class Value; }

namespace jetanvil::viz::detail {

using ControlClock = std::chrono::steady_clock;

struct Edit {
    std::string name, operation;
    std::size_t index;
    std::int64_t seq;
    ControlClock::time_point start;
    Setting value;
    std::atomic<const char*> status{nullptr};

    void receipt(Json::Value& out, const char* result) const;
};

class Controls {
public:
    std::string setup(const Options& options);
    bool enabled() const { return !items.empty(); }
    std::string_view key() const { return secret; }
    std::string error() const;
    void listen(int descriptor);
    void invite(const Json::Value& request, Json::Value& reply);
    void detach();
    void snapshot(Json::Value& out) const;
    void handle(std::string_view path, const Json::Value& request, Json::Value& reply,
                std::shared_ptr<Edit>& wait);
    PollResult dispatch(void* context, bool (*call)(void*, std::string_view, const Setting&));

private:
    struct Item {
        Parameter spec;
        std::optional<Setting> value;
        std::int64_t revision = 0;
        std::shared_ptr<Edit> last{};
    };
    enum class Phase { Idle, Pending, Applying };
    std::atomic<Phase> phase{Phase::Idle};
    mutable std::mutex mutex;
    std::vector<Item> items;
    std::string secret, holder, ticket;
    ControlClock::time_point expiry{};
    ControlClock::time_point nextAttempt{};
    std::int64_t grant = 0, sequence = 0;
    std::shared_ptr<Edit> pending;
    int wake = -1;
    int port = 0;
    bool diagnostics = false;

    const char* change(const Json::Value& request, std::shared_ptr<Edit>& wait);
};

void report(const char* line) noexcept;
bool finiteNumber(double value);
std::string hex(const unsigned char* data, std::size_t size);

}  // namespace jetanvil::viz::detail
