cmake_minimum_required(VERSION 3.15)
project(debug_worker LANGUAGES CXX)
add_executable(probe probe.cpp)
install(TARGETS probe RUNTIME DESTINATION bin)
