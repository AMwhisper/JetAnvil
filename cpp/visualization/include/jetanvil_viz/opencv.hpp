#pragma once
#include "viz.hpp"
#include <opencv2/core/mat.hpp>

namespace jetanvil::viz {

// Only applications using this adapter need OpenCV. A submatrix may have padding after each row.
inline ImageView opencv(const cv::Mat& frame) noexcept {
    if (frame.dims != 2 || !frame.data || !frame.dataend || frame.dataend <= frame.data) return {};
    PixelFormat format;
    switch (frame.type()) {
        case CV_8UC1: format = PixelFormat::Gray8; break;
        case CV_8UC3: format = PixelFormat::BGR8; break;
        case CV_8UC4: format = PixelFormat::BGRA8; break;
        default: return {};
    }
    return {frame.data, static_cast<std::size_t>(frame.dataend - frame.data),
            frame.cols, frame.rows, frame.step[0], format};
}

}  // namespace jetanvil::viz
