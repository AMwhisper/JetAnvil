#pragma once
#include <json/json.h>
#include <string_view>

namespace jetanvil::viz::detail {

// Restrict input to the small, flat objects produced by the dashboard and local invitation client.
bool readFields(std::string_view text, Json::Value& fields);

}  // namespace jetanvil::viz::detail
