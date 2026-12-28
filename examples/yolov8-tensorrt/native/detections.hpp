#pragma once

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <vector>

namespace yolo {
constexpr int anchors = 8400;
constexpr int classes = 80;
constexpr int elements = (4 + classes) * anchors;

struct Box {
    int label;
    float score;
    double left, top, right, bottom;
    double area() const { return (right - left) * (bottom - top); }
};

struct Summary {
    std::vector<Box> boxes;
    float maxScore = 0;
};

inline double overlap(const Box& a, const Box& b) {
    const double width = std::min(a.right, b.right) - std::max(a.left, b.left);
    const double height = std::min(a.bottom, b.bottom) - std::max(a.top, b.top);
    if (width <= 0 || height <= 0) return 0;
    const double intersection = width * height;
    return intersection / (a.area() + b.area() - intersection);
}

// Static, non-end-to-end COCO detection export: [1, 84, 8400] in channel-major order.
inline Summary summarize(const std::vector<float>& output, bool visual = false) {
    if (output.size() != elements) throw std::runtime_error("Unexpected YOLOv8 output length");
    if (!std::all_of(output.begin(), output.end(), [](float x) { return std::isfinite(x); }))
        throw std::runtime_error("Non-finite YOLOv8 output");

    Summary result;
    std::vector<Box> candidates;
    for (int i = 0; i < anchors; ++i) {
        int label = 0;
        float best = 0;
        for (int c = 0; c < classes; ++c) {
            const float score = output[(4 + c) * anchors + i];
            if (score < 0 || score > 1) throw std::runtime_error("Invalid class score");
            if (score > best) {
                label = c;
                best = score;
            }
        }
        result.maxScore = std::max(result.maxScore, best);
        if (best < 0.25f) continue;
        const double x = output[i], y = output[anchors + i];
        const double w = output[2 * anchors + i], h = output[3 * anchors + i];
        if (w <= 0 || h <= 0) throw std::runtime_error("Invalid detection size");
        Box box{label, best, x - w / 2, y - h / 2, x + w / 2, y + h / 2};
        if (visual) {
            box.left = std::max(0.0, box.left);
            box.top = std::max(0.0, box.top);
            box.right = std::min(640.0, box.right);
            box.bottom = std::min(640.0, box.bottom);
            if (box.right <= box.left || box.bottom <= box.top) continue;
        }
        candidates.push_back(box);
    }
    std::stable_sort(candidates.begin(), candidates.end(),
                     [](const Box& a, const Box& b) { return a.score > b.score; });
    auto& kept = result.boxes;
    for (const auto& candidate : candidates) {
        const bool duplicate = std::any_of(kept.begin(), kept.end(), [&](const Box& box) {
            return box.label == candidate.label && overlap(box, candidate) > 0.45;
        });
        if (!duplicate) kept.push_back(candidate);
        if (visual && kept.size() == 100) break;
    }
    return result;
}
}  // namespace yolo
