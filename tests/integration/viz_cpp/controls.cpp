#include <jetanvil_viz/viz.hpp>
#include "../sdk/src/dashboard.hpp"

#include <cassert>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

using namespace jetanvil::viz;
using namespace std::chrono_literals;

void declarations(int port) {
    auto grid = Parameter::toggle("grid", false);
    auto scale = Parameter::integer("size", 1, 0, 10);
    auto fail = [&](std::vector<Parameter> specs) {
        Session invalid({port, {}, false, false, std::move(specs)});
        assert(!invalid.active() && !invalid.error().empty() && invalid.write_key().empty());
        return std::string(invalid.error());
    };
    fail({grid, grid});
    auto name = fail({grid, Parameter::toggle("Invalid Name", false)});
    assert(name.find("#2") != name.npos && name.find("Invalid Name") == name.npos);
    assert(fail({Parameter::integer("size", 3, 4, 5)}).find("size. The initial") != name.npos);
    auto bounds = fail({Parameter::integer(std::string(64, 'x'), 3, 4, 2)});
    assert(bounds.find("minimum is above the maximum.") != name.npos);
    fail({Parameter::integer("n", 1, 0, std::numeric_limits<unsigned long long>::max())});
    fail({Parameter::real("n", 0.0, 0, std::numeric_limits<double>::infinity())});
    fail({Parameter::real("n", std::numeric_limits<double>::quiet_NaN(), 0, 1)});
    fail(std::vector<Parameter>(17, scale));
    Session plain({port});
    assert(plain.active() && plain.write_key().empty());
    assert(plain.poll([](auto, auto) { return true; }) == PollResult::Idle);
}

const char* label(PollResult state) {
    switch (state) {
        case PollResult::Idle: return "idle";
        case PollResult::Busy: return "busy";
        case PollResult::Applied: return "applied";
        case PollResult::Rejected: return "rejected";
        case PollResult::Expired: return "expired";
        case PollResult::Failed: return "failed";
    }
    std::abort();
}

bool handlerStub(std::string_view, const Setting&) {
    std::abort();
}

void expiry() {
    detail::Dashboard data{};
    data.session.assign(32, 'a');
    assert(data.controls.setup({5100, "", false, false, {Parameter::toggle("grid", false)}}).empty());
    auto post = [&](const std::string& action, const std::string& fields) {
        auto body = R"({"session":")" + data.session + R"(",)" + fields + "}";
        return detail::respond(data, "POST /api/" + action + " HTTP/1.1\r\nHost: 127.0.0.1\r\n"
            "Origin: http://127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: "
            + std::to_string(body.size()) + "\r\n\r\n" + body);
    };
    auto reply = post("claim", R"("key":")" + std::string(data.controls.key()) + '"');
    auto start = reply.data.find("\"token\":\"");
    assert(start != std::string::npos);
    auto fields = R"("token":")" + reply.data.substr(start + 9, 64)
        + R"(","name":"grid","value":true,"revision":0,"operation":"0123456789abcdef0123456789abcdef")";
    auto edit = post("change", fields);
    assert(edit.edit);
    edit.edit->start -= 30s;
    auto never = [](void*, std::string_view, const Setting&) -> bool { std::abort(); };
    assert(data.controls.dispatch(nullptr, never) == PollResult::Expired);
    detail::finishEdit(edit);
    assert(edit.data.find("expired") != std::string::npos);
    assert(post("change", fields).data.find("stale") != std::string::npos);
}

int main(int argc, char** argv) {
    assert(argc == 2 && !isatty(STDOUT_FILENO));
    const int port = std::stoi(argv[1]);
    declarations(port);
    expiry();
    Options settings{port, "Display settings", true, true};
    settings.parameters = {Parameter::toggle("grid", false), Parameter::integer("size", 2, 0, 9),
                           Parameter::real("opacity", .5, 0, 1)};
    Session view(settings);
    assert(view.active() && view.write_key().size() == 64);
    // Private pipe to the test driver. Production applications never log this key.
    std::cout << view.write_key() << std::endl;
    int calls = 0;
    for (std::string command; std::cin >> command;) {
        auto handler = [&](std::string_view name, const Setting& value) -> bool {
            assert((name == "grid" && std::holds_alternative<bool>(value)) ||
                   (name == "size" && std::holds_alternative<std::int64_t>(value)) ||
                   (name == "opacity" && std::holds_alternative<double>(value)));
            assert(view.poll([](auto, auto) { return true; }) == PollResult::Busy);
            assert(view.value("calls", ++calls));
            unsigned char pixel = 128;
            view.image({&pixel, 1, 1, 1, 1, PixelFormat::Gray8});
            if (command == "fail") throw std::runtime_error("must stay private");
            if (command == "slow") {
                std::thread overlap([&] { assert(view.poll(handlerStub) == PollResult::Busy); });
                overlap.join();
                std::this_thread::sleep_for(1250ms);
            }
            if (command == "fork") {
                auto pid = fork();
                assert(pid >= 0);
                if (!pid) _exit(!view.write_key().empty() || view.poll(handlerStub) != PollResult::Idle);
                int status;
                assert(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && !WEXITSTATUS(status));
            }
            if (command == "close") view.close();
            if (command == "exit") std::exit(0);
            return command != "reject";
        };
        PollResult state{};
        if (command == "thread") {
            std::thread other([&] { state = view.poll(handler); });
            other.join();
        } else state = view.poll(handler);
        std::cout << label(state) << " " << calls << " " << view.parameter_error() << std::endl;
    }
    view.close();
    assert(view.write_key().empty());
}
