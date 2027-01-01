#include "dashboard.hpp"
#include "assets.generated.hpp"

#include <algorithm>
#include <charconv>
#include <json/json.h>

namespace jetanvil::viz::detail {
namespace {

using View = std::string_view;

Json::Value number(const Number& value) {
    if (auto p = std::get_if<double>(&value)) return *p;
    if (auto p = std::get_if<std::int64_t>(&value)) return Json::Int64(*p);
    return Json::nullValue;
}

struct Row {
    std::string id, unit, label;
    std::int64_t seq, us;
    Point latest;
    std::vector<Point> points;
};

std::optional<std::string> snapshot(Dashboard& data, const std::vector<View>& selected) {
    // Copy at most 64 current readings and 4 x 300 points. The publisher never
    // waits for JSON serialization, a socket or a slow browser.
    std::vector<Row> rows;
    rows.reserve(64);
    std::int64_t now;
    {
        std::lock_guard lock(data.mutex);
        using namespace std::chrono;
        now = duration_cast<milliseconds>(Clock::now().time_since_epoch()).count();
        size_t found = 0;
        for (const Stream& s : data.streams) {
            if (s.history.empty()) continue;
            rows.push_back({s.id, s.unit, s.label, s.seq, s.us, s.history.back(), {}});
            if (std::find(selected.begin(), selected.end(), s.id) != selected.end()) {
                ++found;
                rows.back().points.assign(s.history.begin(), s.history.end());
            }
        }
        if (found != selected.size()) return {};
    }

    Json::Value root(Json::objectValue);
    root["session"] = data.session;
    root["title"] = data.title;
    root["port"] = data.port;
    if (data.preview.enabled) root["preview"] = data.preview.ended ? "ended" : "ready";
    auto& samples = root["samples"] = Json::arrayValue;
    auto& history = root["history"] = Json::objectValue;
    for (const auto& row : rows) {
        Json::Value item(Json::objectValue);
        item["v"] = 1;
        item["session"] = data.session;
        item["type"] = "sample";
        item["payload_length"] = 0;
        item["stream"] = row.id;
        item["label"] = row.label;
        item["unit"] = row.unit;
        item["seq"] = Json::Int64(row.seq);
        item["t_us"] = Json::Int64(row.us);
        item["value"] = number(row.latest.value);
        item["age_ms"] = Json::Int64(now - row.latest.ms);
        samples.append(std::move(item));
        if (row.points.empty()) continue;
        auto& curve = history[row.id] = Json::arrayValue;
        for (const auto& point : row.points) {
            if (now - point.ms >= 60000) continue;
            Json::Value tuple(Json::arrayValue);
            tuple.append(Json::Int64(now - point.ms));
            tuple.append(number(point.value));
            tuple.append(point.gap);
            curve.append(std::move(tuple));
        }
    }
    Json::StreamWriterBuilder writer;
    writer["indentation"] = "";
    writer["emitUTF8"] = true;
    return Json::writeString(writer, root);
}

Response reply(View status, View mime = "text/plain", View body = {}, bool head = false, bool keep = false) {
    std::string out = "HTTP/1.1 ";
    out += status;
    out += "\r\nContent-Type: ";
    out += mime;
    out += "; charset=utf-8\r\nContent-Length: ";
    out += std::to_string(body.size());
    out += keep ? "\r\nConnection: keep-alive" : "\r\nConnection: close";
    out += "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
           "Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'\r\n"
           "Referrer-Policy: no-referrer\r\n\r\n";
    if (!head) out += body;
    return {std::move(out), keep};
}

std::string lower(View text) {
    std::string out(text);
    for (auto& c : out) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    return out;
}

bool validHost(View value) {
    auto colon = value.find(':');
    auto name = lower(value.substr(0, colon));
    if (name != "localhost" && name != "127.0.0.1") return false;
    if (colon == View::npos) return true;
    auto port = value.substr(colon + 1);
    return !port.empty() && port.size() <= 5 && port.find_first_not_of("0123456789") == View::npos;
}

constexpr View bad = "400 Bad Request", forbidden = "403 Forbidden", missing = "404 Not Found";

Response values(Dashboard& data, View path, bool head, bool keep) {
    std::vector<View> selected;
    auto mark = path.find('?');
    if (mark != View::npos) {
        auto query = path.substr(mark + 1);
        constexpr View prefix = "session=", middle = "&history=";
        if (query.substr(0, prefix.size()) != prefix) return reply(bad);
        query.remove_prefix(prefix.size());
        auto id = query.substr(0, 32);
        if (id.size() != 32 || id.find_first_not_of("0123456789abcdef") != View::npos
            || query.substr(32, middle.size()) != middle) return reply(bad);
        query.remove_prefix(32 + middle.size());
        if (query.empty() || query.size() > 259
            || query.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-,") != View::npos)
            return reply(bad);
        if (id != data.session) return reply("409 Conflict");
        for (;;) {
            auto comma = query.find(',');
            auto key = query.substr(0, comma);
            if (key.empty() || key.size() > 64 || key.front() < 'a' || key.front() > 'z'
                || selected.size() >= 4 || std::find(selected.begin(), selected.end(), key) != selected.end())
                return reply(bad);
            selected.push_back(key);
            if (comma == View::npos) break;
            query.remove_prefix(comma + 1);
        }
    }
    auto body = snapshot(data, selected);
    if (!body) return reply(missing);
    if (body->size() > 131072) return reply("503 Service Unavailable");
    return reply("200 OK", "application/json", *body, head, keep);
}

Response preview(Dashboard& data, View path, bool keep) {
    constexpr View prefix = "/frame.jpg?session=", middle = "&after=", suffix = "&soon=1";
    if (path.substr(0, prefix.size()) != prefix) return reply(missing);
    path.remove_prefix(prefix.size());
    auto id = path.substr(0, 32);
    if (id.size() != 32 || id.find_first_not_of("0123456789abcdef") != View::npos
        || path.substr(32, middle.size()) != middle) return reply(missing);
    path.remove_prefix(32 + middle.size());
    const bool soon = path.size() >= suffix.size() && path.substr(path.size() - suffix.size()) == suffix;
    if (soon) path.remove_suffix(suffix.size());
    std::int64_t cursor = -1;
    if (path != "-1") {
        if (path.empty() || path.size() > 16 || path.front() == '-' || (path.front() == '0' && path.size() > 1))
            return reply(missing);
        const auto* end = path.data() + path.size();
        auto result = std::from_chars(path.data(), end, cursor);
        if (result.ec != std::errc{} || result.ptr != end || cursor > 9007199254740991LL)
            return reply(missing);
    }
    if (id != data.session) return reply("409 Conflict");
    if (data.preview.ended) return reply("410 Gone");
    auto pull = std::make_unique<Pull>(data.preview, cursor, soon);
    if (!pull->admitted) return reply("503 Service Unavailable");
    return {"", keep, std::move(pull)};
}

}  // namespace

void finishPull(Response& response) {
    const auto& frame = response.pull->frame;
    if (!frame && response.pull->ended()) {
        response = reply("410 Gone");
        return;
    }
    auto& out = response.data;
    if (frame) {
        out = "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: ";
        out += std::to_string(frame->jpeg.size());
        out += "\r\nX-Seq: ";
        out += std::to_string(frame->sequence);
    } else {
        out = "HTTP/1.1 204 No Content";
    }
    out += response.keep ? "\r\nConnection: keep-alive" : "\r\nConnection: close";
    out += "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
           "Cross-Origin-Resource-Policy: same-origin\r\n\r\n";
}

Response respond(Dashboard& data, View request) {
    // A single complete bounded header. Never interpret a read body as a second request.
    auto end = request.find("\r\n\r\n");
    if (request.size() > 8192 || end == View::npos) return reply(bad);
    const bool body = end + 4 != request.size();
    auto line = request.substr(0, request.find("\r\n"));
    request.remove_prefix(line.size() + 2);
    auto split = line.find(' ');
    if (split == View::npos) return reply(bad);
    auto method = line.substr(0, split);
    line.remove_prefix(split + 1);
    split = line.find(' ');
    if (split == View::npos) return reply(bad);
    auto path = line.substr(0, split);
    auto version = line.substr(split + 1);
    if (version != "HTTP/1.1" && version != "HTTP/1.0") return reply(bad);
    bool head = method == "HEAD";
    if (method != "GET" && !head) return reply("405 Method Not Allowed");

    if (body) return reply(bad);
    bool cross = false, host = false, length = false, connection = false;
    bool keep = !head && version == "HTTP/1.1";
    while (request.size() > 2) {
        auto stop = request.find("\r\n");
        if (stop == View::npos) return reply(bad);
        auto header = request.substr(0, stop);
        request.remove_prefix(stop + 2);
        auto colon = header.find(':');
        if (!colon || colon == View::npos) return reply(bad);
        auto key = lower(header.substr(0, colon));
        if (key.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-") != View::npos) return reply(bad);
        auto value = header.substr(colon + 1);
        for (char byte : value) {
            auto c = static_cast<unsigned char>(byte);
            if ((c < 32 && c != '\t') || c == 127) return reply(bad);
        }
        while (!value.empty() && (value.front() == ' ' || value.front() == '\t')) value.remove_prefix(1);
        while (!value.empty() && (value.back() == ' ' || value.back() == '\t')) value.remove_suffix(1);
        if (key == "host") {
            if (host || !validHost(value)) return reply(forbidden);
            host = true;
        } else if (key == "sec-fetch-site") {
            cross |= value != "same-origin" && value != "none";
        } else if (key == "connection") {
            if (connection) return reply(bad);
            connection = true;
            keep &= lower(value) == "keep-alive";
        } else if (key == "content-length") {
            if (length || value != "0") return reply(bad);
            length = true;
        } else if (key == "expect" || key == "transfer-encoding") {
            return reply(bad);
        }
    }
    if (!host) return reply(forbidden);
    if (path.substr(0, path.find('?')) == "/api/snapshot")
        return cross ? reply(forbidden) : values(data, path, head, keep);
    constexpr View framePath = "/frame.jpg?";
    if (data.preview.enabled && path.substr(0, framePath.size()) == framePath) {
        if (cross) return reply(forbidden);
        if (head) return reply("405 Method Not Allowed");
        return preview(data, path, keep);
    }
    for (const auto& asset : assets)
        if (path == asset.path) return reply("200 OK", asset.mime, asset.body, head);
    return reply(missing);
}

}  // namespace jetanvil::viz::detail
