#include "fields.hpp"
#include <charconv>
#include <locale>
#include <sstream>
#include <utility>

namespace jetanvil::viz::detail {
namespace {

using View = std::string_view;

class Reader {
    View text;
    char peek() const { return text.empty() ? '\0' : text.front(); }

    void skip() {
        while (peek() == ' ' || peek() == '\t' || peek() == '\r' || peek() == '\n') text.remove_prefix(1);
    }
    bool take(char c) {
        if (peek() != c) return false;
        text.remove_prefix(1);
        return true;
    }
    bool digits() {
        const auto start = text.size();
        while (peek() >= '0' && peek() <= '9') text.remove_prefix(1);
        return start != text.size();
    }
    bool word(std::string& out) {
        if (!take('"')) return false;
        const auto start = text;
        while (peek() >= ' ' && peek() <= '~' && peek() != '"' && peek() != '\\') text.remove_prefix(1);
        const auto size = start.size() - text.size();
        if (size > 64 || !take('"')) return false;
        out.assign(start.data(), size);
        return true;
    }
    bool number(Json::Value& out) {
        const auto start = text;
        take('-');
        if (!take('0') && !digits()) return false;
        bool whole = true;
        if (take('.')) {
            whole = false;
            if (!digits()) return false;
        }
        if (take('e') || take('E')) {
            whole = false;
            if (!take('+')) take('-');
            if (!digits()) return false;
        }
        const auto part = start.substr(0, start.size() - text.size());
        if (whole) {
            Json::Int64 integer;
            const auto end = part.data() + part.size();
            auto result = std::from_chars(part.data(), end, integer);
            if (result.ec != std::errc{} || result.ptr != end) return false;
            out = integer;
        } else {
            // Floating-point from_chars is unavailable in some Jetson toolchains.
            std::istringstream in{std::string(part)};
            in.imbue(std::locale::classic());
            double real;
            if (!(in >> real) || !in.eof()) return false;
            out = real;
        }
        return true;
    }
    bool field(Json::Value& out) {
        if (peek() == '"') {
            std::string s;
            if (!word(s)) return false;
            out = std::move(s);
        } else if (text.substr(0, 4) == "true") {
            text.remove_prefix(4);
            out = true;
        } else if (text.substr(0, 5) == "false") {
            text.remove_prefix(5);
            out = false;
        } else return number(out);
        return true;
    }

public:
    explicit Reader(View input) : text(input) {}
    bool read(Json::Value& fields) {
        skip();
        if (!take('{')) return false;
        fields = Json::objectValue;
        do {
            skip();
            std::string key;
            if (fields.size() >= 8 || !word(key) || fields.isMember(key)) return false;
            skip();
            if (!take(':')) return false;
            skip();
            if (!field(fields[key])) return false;
            skip();
        } while (take(','));
        if (!take('}')) return false;
        skip();
        return text.empty();
    }
};

}  // namespace

bool readFields(View text, Json::Value& fields) {
    return text.size() <= 2048 && Reader(text).read(fields);
}

}  // namespace jetanvil::viz::detail
