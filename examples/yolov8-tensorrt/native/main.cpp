// JetAnvil synthetic (v1), image (v2) and video (v3) inference. Only load engines from a trusted source.
#include "frame.hpp"
#include <NvInferRuntime.h>
#include <cuda_runtime_api.h>
#include <chrono>
#include <fstream>
#include <initializer_list>
#include <iostream>
#include <memory>
#include <string_view>
#include <utility>

namespace {
class Logger final : public nvinfer1::ILogger {
public:
    void log(Severity level, const char* message) noexcept override {
        if (level <= Severity::kWARNING) std::cerr << message << '\n';
    }
};

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

void cudaCheck(cudaError_t status) {
    if (status != cudaSuccess) throw std::runtime_error(cudaGetErrorString(status));
}

struct DeviceBuffer {
    void* data = nullptr;
    explicit DeviceBuffer(size_t bytes) { cudaCheck(cudaMalloc(&data, bytes)); }
    ~DeviceBuffer() { cudaFree(data); }
    DeviceBuffer(const DeviceBuffer&) = delete;
    DeviceBuffer& operator=(const DeviceBuffer&) = delete;
};

struct Stream {
    cudaStream_t handle{};
    Stream() { cudaCheck(cudaStreamCreate(&handle)); }
    ~Stream() { cudaStreamDestroy(handle); }
    Stream(const Stream&) = delete;
    Stream& operator=(const Stream&) = delete;
};

bool matches(const nvinfer1::Dims& dims, std::initializer_list<int> shape) {
    return dims.nbDims == static_cast<int>(shape.size()) && std::equal(shape.begin(), shape.end(), dims.d);
}

std::unique_ptr<nvinfer1::ICudaEngine> load(nvinfer1::IRuntime& runtime, const char* path) {
    std::ifstream input(path, std::ios::binary | std::ios::ate);
    const std::streamoff size = input.tellg();
    require(size > 0 && size <= (8LL << 30), "Invalid engine size");
    std::vector<char> bytes(static_cast<size_t>(size));
    input.seekg(0);
    require(static_cast<bool>(input.read(bytes.data(), size)), "Engine read failed");
    std::unique_ptr<nvinfer1::ICudaEngine> engine(runtime.deserializeCudaEngine(bytes.data(), bytes.size()));
    require(engine != nullptr, "TensorRT could not deserialize the engine");
    return engine;
}

void execute(std::string_view action, const char* path, const char* frame) {
    Logger logger;
    std::unique_ptr<nvinfer1::IRuntime> runtime(nvinfer1::createInferRuntime(logger));
    require(runtime != nullptr, "TensorRT runtime unavailable");
    const auto engine = load(*runtime, path);
    require(engine->getNbIOTensors() == 2, "Expected one input and one output");
    const char* input = nullptr;
    const char* output = nullptr;
    for (int i = 0; i < 2; ++i) {
        const char* name = engine->getIOTensorName(i);
        require(name && engine->getTensorDataType(name) == nvinfer1::DataType::kFLOAT &&
                    engine->getTensorFormat(name) == nvinfer1::TensorFormat::kLINEAR &&
                    engine->getTensorLocation(name) == nvinfer1::TensorLocation::kDEVICE,
                "Expected linear FP32 I/O on the GPU");
        if (engine->getTensorIOMode(name) == nvinfer1::TensorIOMode::kINPUT) input = name;
        if (engine->getTensorIOMode(name) == nvinfer1::TensorIOMode::kOUTPUT) output = name;
    }
    require(input && output && matches(engine->getTensorShape(input), {1, 3, 640, 640}) &&
                matches(engine->getTensorShape(output), {1, 4 + yolo::classes, yolo::anchors}),
            "Expected static YOLOv8 detection tensors [1,3,640,640] and [1,84,8400]");
    std::unique_ptr<nvinfer1::IExecutionContext> context(engine->createExecutionContext());
    require(context != nullptr, "TensorRT could not create an execution context");
    if (action == "--check-engine") {
        std::cout << R"({"version":1,"operation":"check","compatible":true,"inputShape":[1,3,640,640]})" << '\n';
        return;
    }

    constexpr size_t inputBytes = 3 * 640 * 640 * sizeof(float);
    constexpr size_t outputBytes = yolo::elements * sizeof(float);
    DeviceBuffer image(inputBytes), prediction(outputBytes);
    Stream stream;
    std::vector<float> host(yolo::elements);
    require(context->setTensorAddress(input, image.data) && context->setTensorAddress(output, prediction.data),
            "Could not bind tensor addresses");
    std::vector<float> rgb;
    if (frame) {
        std::ifstream file(frame, std::ios::binary);
        rgb = yolo::readFrame(file);
    }
    // Wall clock for input transfer, TensorRT execution, output transfer and
    // synchronization. Decode, letterboxing, model loading and NMS are excluded.
    auto infer = [&](const float* pixels) {
        const auto start = std::chrono::steady_clock::now();
        if (pixels)
            cudaCheck(cudaMemcpyAsync(image.data, pixels, inputBytes, cudaMemcpyHostToDevice, stream.handle));
        else
            cudaCheck(cudaMemsetAsync(image.data, 0, inputBytes, stream.handle));
        require(context->enqueueV3(stream.handle), "TensorRT enqueue failed");
        cudaCheck(cudaMemcpyAsync(host.data(), prediction.data, outputBytes, cudaMemcpyDeviceToHost, stream.handle));
        cudaCheck(cudaStreamSynchronize(stream.handle));
        const std::chrono::duration<double, std::milli> elapsed = std::chrono::steady_clock::now() - start;
        return elapsed.count();
    };
    if (action == "--video") {
        std::cerr << "Streaming RGB frames with one TensorRT execution context.\n";
        yolo::stream(std::cin, std::cout, [&](const std::vector<float>& pixels) {
            const auto elapsed = infer(pixels.data());
            return std::make_pair(elapsed, yolo::summarize(host, true));
        });
    } else if (frame) {
        std::cerr << "Running one warm-up and five timed passes on the selected image.\n";
        infer(rgb.data());
        yolo::Timings timings;
        for (double& t : timings) t = infer(rgb.data());
        yolo::report(std::cout, yolo::summarize(host, true), timings);
    } else {
        std::cerr << "Running one synthetic 640x640 frame.\n";
        const double elapsed = infer(nullptr);
        const auto summary = yolo::summarize(host);
        std::cout << R"({"version":1,"operation":"run","frames":1,"detections":)" << summary.boxes.size()
                  << R"(,"maxScore":)" << summary.maxScore << R"(,"latencyMs":)" << elapsed << "}\n";
    }
}
}  // namespace

int main(int argc, char** argv) {
    try {
        require((argc == 4 || argc == 6) && std::string_view(argv[2]) == "--engine",
                "Usage: yolov8-onnx (--check-engine|--infer|--video) --engine FILE [--image RGB640]");
        const std::string_view action(argv[1]);
        require(action == "--check-engine" || action == "--infer" || action == "--video", "Invalid action");
        if (argc == 6)
            require(action == "--infer" && std::string_view(argv[4]) == "--image", "Invalid image option");
        execute(action, argv[3], argc == 6 ? argv[5] : nullptr);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
