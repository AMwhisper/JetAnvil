#include <jetanvil_viz/viz.hpp>
#include <cassert>
#include <iostream>
#include <poll.h>
#include <unistd.h>

using namespace jetanvil::viz;

int main(int argc, char** argv) {
    assert(argc == 3);
    Options config{std::stoi(argv[1]), "First"};
    config.parameters = {Parameter::toggle("grid", false)};
    Session first(config);
    config.port = std::stoi(argv[2]);
    config.title = "Second";
    Session second(config);
    assert(first.active() && second.active());
    std::cout << getpid() << " ready" << std::endl;
    while (second.active()) {
        auto accept = [](std::string_view, const Setting&) { return true; };
        first.poll(accept);
        second.poll(accept);
        pollfd input{STDIN_FILENO, POLLIN, 0};
        if (poll(&input, 1, 10) > 0) {
            std::string command;
            if (!std::getline(std::cin, command)) break;
            if (command == "close") {
                first.close();
                std::cout << "first closed" << std::endl;
            }
        }
    }
}
