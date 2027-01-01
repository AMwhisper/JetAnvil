#include "controls.hpp"
#include "fields.hpp"

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <sys/random.h>
#include <unistd.h>

namespace jetanvil::viz::detail {
using namespace std::chrono_literals;
namespace {
constexpr std::int64_t limit = 9007199254740991LL;
using View = std::string_view;

bool safe(std::int64_t n) { return n >= -limit && n <= limit; }

bool goodName(View name) {
    return !name.empty() && name.size() <= 64 && name.front() >= 'a' && name.front() <= 'z'
           && name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-") == View::npos;
}

// What is wrong with a declaration, or nullptr.
const char* problem(const Parameter& p) {
    if (!goodName(p.name))
        return "Use a name of 1-64 lowercase letters, digits, _ or -, starting with a letter.";
    if (p.initial.index() != p.minimum.index() || p.initial.index() != p.maximum.index()
        || (std::holds_alternative<bool>(p.initial) && (std::get<bool>(p.minimum) || !std::get<bool>(p.maximum))))
        return "Use Parameter::toggle, integer or real.";
    if (std::holds_alternative<bool>(p.initial)) return nullptr;
    for (const auto* x : {&p.initial, &p.minimum, &p.maximum}) {
        if (auto integer = std::get_if<std::int64_t>(x)) {
            if (!safe(*integer)) return "Use integers between -9007199254740991 and 9007199254740991.";
        } else if (!finiteNumber(std::get<double>(*x))) return "Use finite numbers.";
    }
    if (p.minimum > p.maximum) return "The minimum is above the maximum.";
    if (p.initial < p.minimum || p.initial > p.maximum) return "The initial value is outside the bounds.";
    return nullptr;
}

std::optional<Setting> checked(const Parameter& p, const Json::Value& raw) {
    if (std::holds_alternative<bool>(p.initial)) {
        if (raw.isBool()) return raw.asBool();
        return {};
    }
    Setting value;
    if (raw.type() == Json::intValue && safe(raw.asInt64())) {
        if (std::holds_alternative<double>(p.initial)) value = raw.asDouble();
        else value = static_cast<std::int64_t>(raw.asInt64());
    } else if (std::holds_alternative<double>(p.initial) && raw.type() == Json::realValue
               && finiteNumber(raw.asDouble())) {
        value = raw.asDouble();
    } else return {};
    if (value < p.minimum || value > p.maximum) return {};
    return value;
}

Json::Value json(const Setting& value) {
    if (auto p = std::get_if<bool>(&value)) return *p;
    if (auto p = std::get_if<double>(&value)) return *p;
    return Json::Int64(std::get<std::int64_t>(value));
}

std::string randomKey() {
    unsigned char bytes[32];
    if (getrandom(bytes, sizeof bytes, GRND_NONBLOCK) != sizeof bytes) return {};
    return hex(bytes, sizeof bytes);
}

bool matches(const Json::Value& candidate, View expected) {
    if (expected.size() != 64 || !candidate.isString()) return false;
    auto text = candidate.asString();
    if (text.size() != expected.size()) return false;
    volatile unsigned diff = 0;
    for (std::size_t i = 0; i < expected.size(); ++i)
        diff = diff | static_cast<unsigned>(text[i] ^ expected[i]);
    return diff == 0;
}

}  // namespace

void Edit::receipt(Json::Value& out, const char* result) const {
    out["name"] = name;
    out["operation"] = operation;
    out["seq"] = Json::Int64(seq);
    if (result) out["status"] = result;
    else out["seconds"] = Json::Int64(std::chrono::duration_cast<std::chrono::seconds>(
        ControlClock::now() - start).count());
}

std::string Controls::setup(const Options& options) {
    if (options.parameters.empty()) return {};
    if (options.parameters.size() > 16) return "Declare at most 16 display parameters.";
    diagnostics = options.diagnostics;
    port = options.port;
    for (const auto& p : options.parameters) {
        if (const char* reason = problem(p)) {
            // A name that breaks the rules may hold anything, so count instead of printing it.
            const auto which = goodName(p.name) ? p.name : "#" + std::to_string(items.size() + 1);
            return "Display parameter " + which + ". " + reason;
        }
        for (const auto& item : items)
            if (p.name == item.spec.name) return "Duplicate display parameter " + p.name + ".";
        items.push_back({p, p.initial});
    }
    secret = randomKey();
    if (secret.empty()) return "Cannot initialize display settings.";
    return {};
}

void Controls::listen(int descriptor) {
    std::lock_guard lock(mutex);
    wake = descriptor;
}

void Controls::detach() {
    std::lock_guard lock(mutex);
    wake = -1;
}

std::string Controls::error() const {
    std::lock_guard lock(mutex);
    std::string names;
    for (const auto& item : items) {
        if (!item.value) {
            if (!names.empty()) names += ", ";
            names += item.spec.name;
        }
    }
    if (names.empty()) return {};
    return "The application handler failed for " + names + ".";
}

void Controls::snapshot(Json::Value& out) const {
    std::lock_guard lock(mutex);
    out["grant"] = Json::Int64(grant);
    out["unknown"] = false;
    auto& rows = out["items"] = Json::arrayValue;
    for (const auto& item : items) {
        const auto& p = item.spec;
        const auto flag = std::holds_alternative<bool>(p.initial);
        Json::Value row(Json::objectValue);
        row["name"] = p.name;
        row["kind"] = flag ? "bool" : std::holds_alternative<double>(p.initial) ? "float" : "int";
        row["minimum"] = flag ? Json::Value{} : json(p.minimum);
        row["maximum"] = flag ? Json::Value{} : json(p.maximum);
        row["value"] = item.value ? json(*item.value) : Json::Value{};
        row["revision"] = Json::Int64(item.revision);
        auto& last = row["last"];
        if (item.last) item.last->receipt(last, item.last->status);
        rows.append(std::move(row));
    }
    if (pending) pending->receipt(out["pending"], nullptr);
}

const char* Controls::change(const Json::Value& request, std::shared_ptr<Edit>& wait) {
    if (pending) return "busy";
    if (request.size() != 6 || !request["operation"].isString() || !request["name"].isString()
        || request["revision"].type() != Json::intValue) return "invalid";
    const auto op = request["operation"].asString();
    const auto name = request["name"].asString();
    const auto revision = request["revision"].asInt64();
    if (op.size() != 32 || op.find_first_not_of("0123456789abcdef") != std::string::npos
        || revision < 0 || !safe(revision)) return "invalid";
    auto item = std::find_if(items.begin(), items.end(), [&](const Item& i) { return i.spec.name == name; });
    if (item == items.end()) return "invalid";
    if (item->revision != revision) return "stale";
    auto value = checked(item->spec, request["value"]);
    if (!value) return "invalid";
    for (const auto& other : items)
        if (other.last && other.last->operation == op) return "stale";
    auto edit = std::make_shared<Edit>();
    edit->name = name;
    edit->operation = op;
    edit->value = *value;
    edit->index = static_cast<std::size_t>(item - items.begin());
    edit->seq = ++sequence;
    edit->start = ControlClock::now();
    wait = pending = std::move(edit);
    phase = Phase::Pending;
    return nullptr;
}

// Only the peer-checked local socket can create an invitation. Issuing one does not transfer control.
void Controls::invite(const Json::Value& request, Json::Value& reply) {
    std::lock_guard lock(mutex);
    if (request.isMember("cancel")) {
        if (matches(request["cancel"], ticket)) ticket.clear();
        return;
    }
    ticket = randomKey();
    if (ticket.empty()) return;
    expiry = ControlClock::now() + 30s;
    reply["ticket"] = ticket;
}

void Controls::handle(View path, const Json::Value& request, Json::Value& reply,
                      std::shared_ptr<Edit>& wait) {
    std::lock_guard lock(mutex);
    const bool claim = path == "/api/claim" && request.isMember("key");
    const bool redeem = path == "/api/redeem" && request.isMember("ticket");
    if ((claim || redeem) && request.size() == 2) {
        if (redeem && (ControlClock::now() >= expiry || !matches(request["ticket"], ticket))) {
            reply["status"] = "denied";
            return;
        }
        if (claim && !matches(request["key"], secret)) {
            auto now = ControlClock::now();
            if (now < nextAttempt) reply["status"] = "slow_down";
            else {
                nextAttempt = now + 500ms;
                reply["status"] = "denied";
            }
            return;
        }
        auto token = randomKey();
        if (token.empty()) {
            reply["status"] = "denied";
            return;
        }
        ticket.clear();
        holder = std::move(token);
        reply["token"] = holder;
        reply["status"] = "claimed";
        reply["grant"] = Json::Int64(++grant);
        return;
    }
    if (!matches(request["token"], holder)) {
        reply["status"] = "denied";
    } else if (path == "/api/verify" && request.size() == 2) {
        reply["status"] = "verified";
        reply["grant"] = Json::Int64(grant);
    } else if (path == "/api/release" && request.size() == 2) {
        holder.clear();
        ++grant;
        reply["status"] = "released";
    } else if (path == "/api/change") {
        if (auto reason = change(request, wait)) reply["status"] = reason;
    } else reply["status"] = "invalid";
}

PollResult Controls::dispatch(void* context, bool (*call)(void*, View, const Setting&)) {
    // The callback may migrate across executor threads between polls, never during a poll.
    auto expected = phase.load();
    if (expected == Phase::Idle) return PollResult::Idle;
    if (expected == Phase::Applying || !phase.compare_exchange_strong(expected, Phase::Applying))
        return PollResult::Busy;
    // Pending is immutable until this poll commits. No dashboard locks around application code.
    const auto edit = pending;
    const auto owner = getpid();
    auto result = PollResult::Expired;
    const char* status = "expired";
    if (ControlClock::now() - edit->start < 30s) {
        try {
            const bool applied = call(context, edit->name, edit->value);
            result = applied ? PollResult::Applied : PollResult::Rejected;
            status = applied ? "applied" : "rejected";
        } catch (...) {
            result = PollResult::Failed;
            status = "failed";
        }
    }
    if (owner != getpid()) return PollResult::Failed;
    if (result == PollResult::Failed && diagnostics) {
        char line[256];
        std::snprintf(line, sizeof line, "JetAnvil dashboard on port %d: handler failed for %s.\n",
                      port, edit->name.c_str());
        report(line);
    }
    std::lock_guard lock(mutex);
    auto& item = items[edit->index];
    if (result == PollResult::Applied) item.value = edit->value;
    if (result == PollResult::Failed) item.value.reset();
    ++item.revision;
    item.last = edit;
    pending.reset();
    edit->status = status;
    phase = Phase::Idle;
    if (wake >= 0) {
        std::uint64_t one = 1;
        while (write(wake, &one, sizeof one) < 0 && errno == EINTR) {}
    }
    return result;
}

}  // namespace jetanvil::viz::detail
