"""Exercise the real YOLOv8 postprocessing on CPU without a TensorRT installation."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest


def test_static_detection_output(tmp_path):
    compiler = shutil.which("g++")
    if compiler is None:
        pytest.skip("The optional YOLOv8 CPU test needs a C++17 compiler")
    native = Path(__file__).resolve().parents[2] / "examples/yolov8-tensorrt/native"
    exe = tmp_path / "detections"
    source = r"""
#include "frame.hpp"
#include <iostream>
#include <sstream>
#include <cassert>
#include <limits>

int main() {
    using namespace yolo;
    std::vector<float> input(elements, 0);
    assert(summarize(input).boxes.size() == 0);
    auto add = [&](int index, int label, float score, float x) {
        input[index] = x;
        input[anchors + index] = 120;
        input[2 * anchors + index] = 30;
        input[3 * anchors + index] = 40;
        input[(4 + label) * anchors + index] = score;
    };
    add(0, 1, 0.9f, 100);
    add(1, 1, 0.6f, 101);  // same class and high overlap
    add(2, 2, 0.4f, 100);  // another class
    add(3, 2, 0.2f, 400);  // below score threshold
    add(anchors - 1, classes - 1, 0.25f, 200);
    const Summary summary = summarize(input);
    assert(summary.boxes.size() == 3 && summary.maxScore == 0.9f);
    const auto visual = summarize(input, true);
    assert(visual.boxes.size() == 3 && visual.boxes[0].label == 1 && visual.boxes[1].label == 2);
    assert(visual.boxes[2].label == 79 && visual.boxes[2].score == 0.25f);
    report(std::cout, visual, {1.0, 2.0, 3.0, 4.0, 5.0});
    add(4, 10, 0.99f, 636);
    add(5, 10, 0.98f, 720);
    auto clipped = summarize(input, true);
    assert(clipped.boxes.size() == 4 && clipped.boxes[0].right == 640);
    for (int i=0; i<200; ++i) add(i, i % classes, 0.99f, i * 3);
    assert(summarize(input, true).boxes.size() == 100);
    constexpr int plane = 640 * 640;
    std::string bytes(3 * plane, 0);
    bytes[0] = 127;
    bytes[1] = static_cast<char>(255);
    bytes.back() = 30;
    std::istringstream image(bytes);
    auto rgb = readFrame(image);
    assert(rgb[0] == 127 / 255.0f && rgb[plane] == 1 && rgb[2 * plane] == 0);
    assert(rgb.back() == 30 / 255.0f);
    for (auto size : {3 * plane - 1, 3 * plane + 1}) {
        std::istringstream bad(std::string(size, 0));
        try { readFrame(bad); assert(false); }
        catch (const std::runtime_error&) {}
    }
    std::istringstream video(bytes + std::string(3 * plane, 0));
    int index = 0;
    auto infer = [&](const std::vector<float>& frame) {
        assert(frame[0] == (index == 0 ? 127 / 255.0f : 0));
        return std::make_pair(++index * 1.25, visual);
    };
    stream(video, std::cout, infer);
    assert(index == 2);
    for (auto size : {0, 3 * plane - 1, 3 * plane + 1}) {
        std::istringstream bad(std::string(size, 0));
        std::ostringstream output;
        try { stream(bad, output, infer); assert(false); }
        catch (const std::runtime_error&) {}
    }
    auto expectFailure = [&]() {
        try { summarize(input); }
        catch (const std::runtime_error&) { return; }
        assert(false);
    };
    input.back() = 1.1f;
    expectFailure();
    input.back() = std::numeric_limits<float>::quiet_NaN();
    expectFailure();
    input.pop_back();
    expectFailure();
}
"""
    subprocess.run([compiler, "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(native),
                    "-x", "c++", "-", "-o", str(exe)], check=True, input=source, text=True, timeout=30)
    lines = subprocess.check_output([exe], timeout=10).splitlines()
    result, first, second = map(json.loads, lines)
    assert result["version"] == 2 and result["operation"] == "run"
    assert result["frames"] == 1 and result["detections"] == len(result["boxes"]) == 3
    assert result["latencyMs"] == 3 and result["timingsMs"] == [1, 2, 3, 4, 5]
    assert result["boxes"][0] == {"classId": 1, "score": pytest.approx(0.9),
                                   "x1": 85, "y1": 100, "x2": 115, "y2": 140}
    for index, frame in enumerate([first, second], 1):
        assert frame == {"version": 3, "operation": "video", "index": index,
                         "latencyMs": index * 1.25, "boxes": result["boxes"]}
