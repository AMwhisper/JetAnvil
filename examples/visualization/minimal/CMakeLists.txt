cmake_minimum_required(VERSION 3.16)
project(dashboard LANGUAGES CXX)

add_executable(dashboard dashboard.cpp)
add_subdirectory(jetanvil_viz)
target_link_libraries(dashboard PRIVATE JetAnvil::viz)
install(TARGETS dashboard RUNTIME DESTINATION bin)
