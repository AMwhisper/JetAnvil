"""Exercise the real YOLOv8 postprocessing on CPU without a TensorRT installation."""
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
#include "detections.hpp"
#include <cassert>
#include <limits>

int main() {
    using namespace yolo;
    std::vector<float> input(elements, 0);
    assert(summarize(input).detections == 0);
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
    assert(summary.detections == 3 && summary.maxScore == 0.9f);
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
    subprocess.run([exe], check=True, timeout=10)
