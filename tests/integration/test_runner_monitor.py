"""Read-only host metrics on the SSH Runner, independent of projects and inference."""

import io
import subprocess
import time
from types import SimpleNamespace

import pytest

from test_runner import INIT, request, run, runner
from test_runner_artifacts import session
from test_runner_process import START, launch, read, stop
from test_runner_project import ABORT, plan, upload

SAMPLE = "device.sample"
GPU = "NVIDIA GPU 0"
EMPTY = dict(cpuPercent=None, gpuPercent=None, gpuSource=None, memoryUsedMiB=None, memoryTotalMiB=None,
             temperatureC=None, sensor=None, cpuMHz=None, gpuMHz=None, powerW=None, powerSource=None)


def test_remote_samples_are_session_scoped_and_do_not_prepare_a_workspace(tmp_path):
    _, unsupported = run(tmp_path, INIT, request(1, SAMPLE))
    assert unsupported["error"]["code"] == -32601
    (tmp_path / "runner.py").unlink()
    with session(tmp_path) as first, session(tmp_path) as second:
        for bad in ([], None, 0, {"deviceId": "orin-sample"}, {"path": "/proc/stat"}, {"command": "whoami"}):
            first(SAMPLE, bad, -32602)
        start = first(SAMPLE, {})
        assert start.keys() == EMPTY.keys()
        assert start["cpuPercent"] is None
        time.sleep(0.1)
        updated = first(SAMPLE, {})
        assert 0 <= updated["cpuPercent"] <= 100
        assert 0 <= updated["memoryUsedMiB"] <= updated["memoryTotalMiB"]
        assert second(SAMPLE, {})["cpuPercent"] is None
    assert not list(tmp_path.iterdir())


def test_sampling_cannot_interrupt_pty_or_pending_transfer(tmp_path):
    application = launch(tmp_path)
    files = {"file": b"pending"}
    with session(tmp_path) as monitor, session(tmp_path) as app, session(tmp_path) as deploy:
        process = app(START, application)
        read(app, process, b"ready")
        ticket = upload(deploy, plan(files, "apps/another"), files, [0])
        deploy(SAMPLE, {}, -32015)
        app(SAMPLE, {}, -32017)
        assert monitor(SAMPLE, {}).keys() == EMPTY.keys()
        assert deploy(ABORT, ticket) == {"aborted": True}
        stop(app, process)


def test_cpu_delta_ignores_guest_ticks_and_restarts_after_invalid_snapshots(monkeypatch):
    lines = iter([b"cpu 30 10 20 500 90 5 2 3 20 5\ncpu0 2000 0 100 300 0 0 0 0\n",
                  b"cpu 60 10 30 530 110 6 4 10 40 10\n",
                  b"cpu 60 10 30 530 110 6 4 10 40 10\n",
                  b"cpu 90 10 30 530 100 6 4 10 40 10\n",
                  b"cpu 90 10 invalid 530 100 6 4 10 40 10\n",
                  b"cpu0 90 10 30 530 100 6 4 10 40 10\n"])

    def stats(path, mode):
        assert path == "/proc/stat" and mode == "rb"
        return io.BytesIO(next(lines))

    monkeypatch.setattr(runner, "open", stats, raising=False)
    previous = None
    for expected in (None, 50, None, None, None, None):
        current = runner.cpu_ticks()
        assert runner.cpu_usage(previous, current) == expected
        previous = current


@pytest.fixture
def sensors(tmp_path, monkeypatch):
    # No host sysfs or executable participates when testing a synthetic sensor layout.
    values = {}
    for key in ("HWMON", "CPU_ROOT", "THERMAL"):
        monkeypatch.setattr(runner, key, tmp_path)
    monkeypatch.setattr(runner, "optional", lambda path: values.get(path, ""))
    monkeypatch.setattr(runner, "cpu_ticks", lambda: None)
    monkeypatch.setattr(runner, "os", SimpleNamespace(uname=lambda: SimpleNamespace(machine="aarch64")))
    monkeypatch.setattr(runner, "query", lambda *a, **kw: pytest.fail("Unexpected program launch"))
    return values


def test_orin_uses_online_mean_cpu_mhz_tegra_units_and_exact_module_rail(sensors, tmp_path):
    for index in range(4):
        (tmp_path / f"cpu{index}").mkdir()
    sensors[str(tmp_path / "cpu0/cpufreq/scaling_cur_freq")] = "1400000"
    sensors[str(tmp_path / "cpu1/online")] = "1"
    sensors[str(tmp_path / "cpu1/cpufreq/cpuinfo_cur_freq")] = "1000000"
    sensors[str(tmp_path / "cpu2/online")] = "0"
    sensors[str(tmp_path / "cpu2/cpufreq/scaling_cur_freq")] = "1900000"
    sensors[str(tmp_path / "cpu3/cpufreq/scaling_cur_freq")] = "999999999"
    sensors[runner.GPU_CLOCK[1]] = "612000000"
    sensors[runner.GPU_LOAD[0]] = "274"
    sensors["/proc/meminfo"] = "MemTotal: 8388608 kB\nMemAvailable: 2621440 kB"
    zone = tmp_path / "thermal_zone4"
    zone.mkdir()
    sensors[str(zone / "type")] = "GPU-therm"
    sensors[str(zone / "temp")] = "47250"
    chip = tmp_path / "hwmon7"
    chip.mkdir()
    sensors[str(chip / "name")] = "ina3221"
    sensors[str(chip / "in1_label")] = "VDD_CPU_GPU_CV"
    sensors[str(chip / "in1_input")] = "5000"
    sensors[str(chip / "curr1_input")] = "900"
    sensors[str(chip / "in2_label")] = "VDD_IN"
    sensors[str(chip / "in2_input")] = "12000"
    assert runner.module_power() is None
    sensors[str(chip / "curr2_input")] = "835"
    assert runner.device_sample(None)[0] == dict(
        cpuPercent=None, gpuPercent=27.4, gpuSource="Tegra", cpuMHz=1200, gpuMHz=612, memoryTotalMiB=8192,
        memoryUsedMiB=5632, temperatureC=47.25, sensor="GPU-therm", powerW=10.02, powerSource="VDD_IN")
    sensors[str(chip / "power2_label")] = "VDD_IN"
    sensors[str(chip / "power2_input")] = "12345000"
    assert runner.module_power() == 12.345
    sensors[str(chip / "name")] = "other"
    assert runner.module_power() is None


def test_missing_invalid_and_zero_sensors_are_distinct(sensors, tmp_path):
    assert runner.device_sample(None)[0] == EMPTY
    sensors[runner.GPU_CLOCK[0]] = "20000000001"
    sensors[runner.GPU_LOAD[0]] = "1001"
    chip = tmp_path / "hwmon1"
    chip.mkdir()
    sensors[str(chip / "name")] = "ina3221"
    sensors[str(chip / "in3_label")] = "VDD_IN"
    sensors[str(chip / "in3_input")] = "5000"
    sensors[str(chip / "curr3_input")] = "-1"
    assert runner.device_sample(None)[0] == EMPTY
    sensors[str(chip / "curr3_input")] = "0"
    sensors[runner.GPU_CLOCK[0]] = "0"
    sensors[runner.GPU_LOAD[0]] = "0"
    assert runner.device_sample(None)[0] == dict(
        EMPTY, gpuSource="Tegra", gpuMHz=0, gpuPercent=0, powerSource="VDD_IN", powerW=0)


@pytest.fixture
def gpu_query(sensors, monkeypatch):
    runner.os.uname = lambda: SimpleNamespace(machine="x86_64")
    responses = []

    def query(args, limit, timeout):
        assert args == ["/usr/bin/nvidia-smi", "-i", "0",
                        "--query-gpu=utilization.gpu,clocks.current.graphics,temperature.gpu,power.draw",
                        "--format=csv,noheader,nounits"]
        assert limit <= 1024 and timeout <= 1
        value = responses.pop()
        if isinstance(value, Exception):
            raise value
        return value

    monkeypatch.setattr(runner, "query", query)
    return responses


def test_desktop_gpu_preserves_primary_temperature_and_does_not_mix_gpu_sources(
        sensors, gpu_query, tmp_path):
    zone = tmp_path / "thermal_zone1"
    zone.mkdir()
    sensors[str(zone / "type")] = "x86_pkg_temp"
    sensors[str(zone / "temp")] = "38000"
    gpu_query.append("34, 900, 56, 34.47\n")
    assert runner.device_sample(None)[0] == dict(
        EMPTY, gpuSource=GPU, gpuPercent=34, gpuMHz=900, temperatureC=38, sensor="x86_pkg_temp",
        powerSource=GPU, powerW=34.47)
    sensors.clear()
    gpu_query.append("[N/A], 0, 56, N/A")
    assert runner.device_sample(None)[0] == dict(EMPTY, gpuSource=GPU, gpuMHz=0, temperatureC=56, sensor=GPU)
    gpu_query.append("N/A, [Not Supported], N/A, 24.00")
    assert runner.device_sample(None)[0] == dict(EMPTY, powerW=24, powerSource=GPU)
    sensors[runner.GPU_LOAD[0]] = "125"
    assert runner.device_sample(None)[0] == dict(EMPTY, gpuSource="Tegra", gpuPercent=12.5)


@pytest.mark.parametrize("result", [
    OSError(), TimeoutError(), subprocess.TimeoutExpired("nvidia-smi", 0.75), ValueError(),
    "", "101, 20001, -101, 1001", "1.2e2, NaN, inf, -2", "0, 10, 5, 0\n0, 0, 0, 0", "1,2",
])
def test_gpu_query_failure_isolated_from_other_metrics(sensors, gpu_query, result):
    sensors["/proc/meminfo"] = "MemTotal: 1024000 kB\nMemAvailable: 512000 kB"
    gpu_query.append(result)
    assert runner.device_sample(None)[0] == dict(EMPTY, memoryUsedMiB=500, memoryTotalMiB=1000)
