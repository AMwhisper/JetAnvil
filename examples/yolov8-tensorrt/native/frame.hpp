#pragma once

#include "detections.hpp"
#include <array>
#include <iomanip>
#include <istream>
#include <numeric>
#include <ostream>

namespace yolo {
using Timings = std::array<double, 5>;

// The host already applied EXIF orientation and letterboxing. The TensorRT
// engine consumes normalized, planar RGB, irrespective of internal FP16 use.
inline std::vector<float> readFrame(std::istream& input) {
    constexpr int plane = 640 * 640;
    std::vector<unsigned char> pixels(3 * plane);
    if (!input.read(reinterpret_cast<char*>(pixels.data()), pixels.size()) ||
        input.peek() != std::char_traits<char>::eof() || input.bad())
        throw std::runtime_error("Expected one packed 640x640 RGB8 frame");
    std::vector<float> result(pixels.size());
    for (int i = 0; i < plane; ++i)
        for (int c = 0; c < 3; ++c)
            result[c * plane + i] = pixels[3 * i + c] / 255.0f;
    return result;
}

inline void report(std::ostream& out, const Summary& summary, const Timings& times) {
    const double mean = std::accumulate(times.begin(), times.end(), 0.0) / times.size();
    out << std::setprecision(17) << R"({"version":2,"operation":"run","frames":1,"detections":)"
        << summary.boxes.size() << R"(,"maxScore":)" << summary.maxScore
        << R"(,"latencyMs":)" << mean << R"(,"timingsMs":[)";
    for (size_t i = 0; i < times.size(); ++i) out << (i ? "," : "") << times[i];
    out << R"(],"boxes":[)";
    for (size_t i = 0; i < summary.boxes.size(); ++i) {
        const auto& b = summary.boxes[i];
        out << (i ? "," : "") << R"({"classId":)" << b.label << R"(,"score":)" << b.score
            << R"(,"x1":)" << b.left << R"(,"y1":)" << b.top << R"(,"x2":)" << b.right
            << R"(,"y2":)" << b.bottom << "}";
    }
    out << "]}\n";
}
}  // namespace yolo
