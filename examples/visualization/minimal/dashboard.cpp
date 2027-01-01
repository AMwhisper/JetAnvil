// Place this file next to jetanvil_viz. In your CMakeLists.txt after add_executable(dashboard dashboard.cpp):
// add_subdirectory(jetanvil_viz)
// target_link_libraries(dashboard PRIVATE JetAnvil::viz)
// Add Web Application manually with device port 5101 and path /.
#include <jetanvil_viz/viz.hpp>

#include <chrono>
#include <iostream>
#include <thread>

int main() {
    jetanvil::viz::Session dashboard({5101, "C++ demo"});
    if (!dashboard.active()) {
        std::cerr << dashboard.error() << '\n';
        return 1;
    }
    for (int tick = 0; tick < 600; ++tick) {
        dashboard.value("tick", tick);
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
}
