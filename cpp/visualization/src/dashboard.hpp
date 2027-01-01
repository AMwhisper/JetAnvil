#pragma once
#include "preview.hpp"
#include "controls.hpp"

#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <unistd.h>
#include <string>
#include <string_view>
#include <thread>
#include <variant>
#include <vector>

namespace jetanvil::viz::detail {

using Clock = std::chrono::steady_clock;
using Number = std::variant<std::monostate, std::int64_t, double>;

struct Point {
    std::int64_t ms;
    Number value;
    bool gap;
};

struct Stream {
    std::string id, name, unit, label;
    std::int64_t seq = -1, us = 0;
    std::deque<Point> history;

    void update(Point point, std::int64_t elapsed);
};

inline constexpr char fullPreview[] = "All 63 value names are taken. Preview reserves the last stream.";
inline constexpr char full[] = "All 64 names are taken. Reuse a fixed set of names.";

struct Dashboard {
    int port;
    std::string title, session;
    Clock::time_point started = Clock::now();
    std::mutex mutex;
    std::vector<Stream> streams;
    Preview preview;
    Controls controls;

    // Return nullptr for a stored sample, otherwise the reason for refusing it.
    const char* publish(std::string_view name, std::optional<std::string_view> unit,
                        std::optional<std::string_view> label, Number value);
};

struct Response {
    std::string data;
    bool keep = false;
    std::unique_ptr<Pull> pull{};
    std::shared_ptr<Edit> edit{};
    std::size_t required = 0;
};

Response respond(Dashboard& dashboard, std::string_view request);
void finishPull(Response& response);
void finishEdit(Response& response);

// Only the service thread uses client sockets. The registry serializes descriptor
// creation and disposal with fork, without taking the publisher's mutex.
class Server {
public:
    explicit Server(Dashboard& source) : dashboard(source) {}
    const char* start();
    void stop() noexcept;
    bool owner() const noexcept;

    std::atomic<bool> running{false};
    std::atomic<bool> failed{false};

private:
    static constexpr std::size_t slots = 16;
    Dashboard& dashboard;
    const int pid = getpid();
    std::thread worker;
    int listener = -1, wake = -1;
    int invitations = -1, issuer = -1;
    int runner = 0;
    void openInvitations() noexcept;
    int inviter() const noexcept;
    void answerInvitation();
    std::array<int, slots> clients;
    Server* next = nullptr;

    void run();
    void release() noexcept;
    void stopLocked() noexcept;
    static void beforeFork();
    static void afterFork();
    static void detach();
    static void shutdownAll();
};

}  // namespace jetanvil::viz::detail
