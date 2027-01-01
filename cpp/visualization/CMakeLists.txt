cmake_minimum_required(VERSION 3.16)
project(jetanvil_viz LANGUAGES CXX)
if(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux")
  message(FATAL_ERROR "The JetAnvil dashboard requires Linux.")
endif()

find_package(Threads REQUIRED)
find_package(jsoncpp CONFIG QUIET)
if(NOT jsoncpp_FOUND)
  message(NOTICE "Missing JsonCpp. On Ubuntu install libjsoncpp-dev for the target architecture.")
  find_package(jsoncpp CONFIG REQUIRED)
endif()
if(NOT TARGET JsonCpp::JsonCpp AND TARGET jsoncpp_lib)
  # JsonCpp before 1.9 has no namespaced target, as on Ubuntu 20.04 and JetPack 5.
  add_library(JsonCpp::JsonCpp INTERFACE IMPORTED)
  set_target_properties(JsonCpp::JsonCpp PROPERTIES INTERFACE_LINK_LIBRARIES jsoncpp_lib)
endif()
if(NOT TARGET JsonCpp::JsonCpp)
  message(FATAL_ERROR "Missing JsonCpp. Install libjsoncpp-dev for the target architecture.")
endif()

# Check the target toolchain, including during cross-compilation. Never run its output.
include(CheckCXXSourceCompiles)
set(CMAKE_TRY_COMPILE_TARGET_TYPE EXECUTABLE)
set(CMAKE_REQUIRED_LIBRARIES JsonCpp::JsonCpp)
unset(JETANVIL_VIZ_LINKS CACHE)
check_cxx_source_compiles([=[
  #include <json/json.h>
  int main() {
    return Json::writeString(Json::StreamWriterBuilder(), Json::Value(Json::Int64(42))).empty();
  }
]=] JETANVIL_VIZ_LINKS)
if(NOT JETANVIL_VIZ_LINKS)
  message(FATAL_ERROR "Cannot link JsonCpp. Check the target's libjsoncpp-dev.")
endif()

add_library(jetanvil_viz STATIC src/session.cpp src/http.cpp src/server.cpp src/preview.cpp src/jpeg.cpp
  src/controls.cpp src/fields.cpp src/invitations.cpp)
# Keep the preview encoder usable in debug builds without changing application flags.
set_source_files_properties(src/jpeg.cpp PROPERTIES COMPILE_OPTIONS "-O2")
add_library(JetAnvil::viz ALIAS jetanvil_viz)
target_compile_features(jetanvil_viz PUBLIC cxx_std_17)
target_include_directories(jetanvil_viz PUBLIC include)
target_link_libraries(jetanvil_viz PRIVATE JsonCpp::JsonCpp Threads::Threads)
set_target_properties(jetanvil_viz PROPERTIES
  POSITION_INDEPENDENT_CODE ON
  CXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON)
