#include <jetanvil_viz/viz.hpp>

#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>

#if __has_include(<json/json.h>)
#error "JsonCpp headers leaked into the dashboard application"
#endif

using jetanvil::viz::Session;
using Text = std::optional<std::string_view>;

bool send(Session& view, const std::string& line) {
    std::istringstream in(line);
    std::string name, n, label, unit;
    std::getline(in, name, '\t');
    std::getline(in, n, '\t');
    std::getline(in, label, '\t');
    std::getline(in, unit);
    Text u, l;
    if (!unit.empty()) u = unit;
    if (!label.empty()) l = label;
    if (n == "None") return view.value(name, nullptr, u, l);
    if (n.find_first_not_of("-0123456789") == std::string::npos)
        return view.value(name, std::stoll(n), u, l);
    return view.value(name, std::strtod(n.c_str(), nullptr), u, l);
}

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    Session view({std::stoi(argv[1]), "通信 · comm_node"});
    if (!view.active()) {
        std::cerr << view.error() << '\n';
        return 1;
    }
    std::cout << "started" << std::endl;
    std::string line;
    while (std::getline(std::cin, line))
        std::cout << (send(view, line) ? "yes" : "no") << std::endl;
}
