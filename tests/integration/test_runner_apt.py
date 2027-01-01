"""APT RPC invariants. All writes use an in-memory package database or a stub child."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from test_runner import INIT, request, runner
from test_runner_workspace import rpc


INSPECT, INSTALL = "apt.inspect", "apt.install"
DIGEST = "a" * 64
CAMERA = {"name": "camera-driver", "constraints": [">=1:2.0~rc1", "<<1:3"], "allowChanges": True}
BASIC = {"name": "libbase", "constraints": [], "allowChanges": False}
REQUIREMENTS = {"requirements": [BASIC, CAMERA]}
NATIVE = "ii \tlibbase\tarm64\t2.0-1\n"
EXTRA = "ii \textra\tall\t1.0\n"
INSTALL_ROWS = "ii \tcamera-driver\tarm64\t1:2.0\n" + EXTRA
CANDIDATES = """libbase:
  Installed: 2.0-1
  Candidate: 3.0-1
camera-driver:
  Installed: (none)
  Candidate: 1:2.0
"""
SUMMARY = "0 upgraded, 2 newly installed, 0 to remove and 3 not upgraded."
SIMULATION = f"""Reading package lists...
{SUMMARY}
Inst extra (1.0 Ubuntu:22.04 [all])
Inst camera-driver (1:2.0 Local [arm64])
Conf extra (1.0 Ubuntu:22.04 [all])
Conf camera-driver (1:2.0 Local [arm64])
"""


@pytest.fixture
def device(monkeypatch):
    """Use dpkg itself for comparisons. No call can reach the host's installer."""
    real = runner.apt_run
    state = SimpleNamespace(inventory=NATIVE, policy=CANDIDATES, summary=SIMULATION,
                            changes=INSTALL_ROWS, calls=[], writes=[], pinned=None)

    def apt(argv, *, install=False):
        state.calls.append(argv)
        if install:
            assert argv[0] == "/usr/bin/apt-get" and "--simulate" not in argv
            state.writes.append(argv)
            state.inventory += state.changes
            return
        if argv[:2] == ["/usr/bin/dpkg", "--compare-versions"]:
            return real(argv)
        if argv[:2] == ["/usr/bin/dpkg", "--print-architecture"]:
            return "arm64\n"
        if argv[0] == "/usr/bin/dpkg-query":
            return state.inventory
        if argv[0] == "/usr/bin/apt-cache":
            if "libbase:arm64" not in argv and state.policy:
                return state.policy[state.policy.index("camera-driver:"):]
            return state.policy
        assert argv[0] == "/usr/bin/apt-get" and "--simulate" in argv
        if "extra=1.0" in argv and state.pinned is not None:
            return state.pinned
        return state.summary

    monkeypatch.setattr(runner, "METHODS", [INSPECT, INSTALL])
    monkeypatch.setattr(runner, "apt_run", apt)
    state.session = runner.Session()
    state.session.handle(INIT)

    def call(method=INSPECT, params=REQUIREMENTS, error=None):
        raw = state.session.handle(request(1, method, **params))
        assert b"private-data" not in raw
        reply = json.loads(raw)
        if error:
            assert reply["error"]["code"] == error
        else:
            assert "result" in reply, reply
            return reply["result"]

    state.call = call
    return state


def test_apt_real_ssh_bootstrap_inspection_is_read_only(tmp_path):
    if not all(Path(path).exists() for path in ("/usr/bin/apt-cache", "/var/lib/dpkg/status")):
        pytest.skip("A Debian system is required for the read-only inventory probe.")
    name = "dpkg"
    response, = rpc(tmp_path, (INSPECT, {"requirements": [{**BASIC, "name": name}]}))
    assert response["result"]["status"] == "ready"
    row, = response["result"]["packages"]
    assert row["name"] == name and row["status"] == "installed" and row["installed"]
    assert not list(tmp_path.iterdir())


def test_compiler_is_queried_by_architecture_and_installed_by_exact_version(device):
    requirements = {"requirements": [BASIC, {**CAMERA, "name": "g++"}]}
    device.policy = CANDIDATES.replace("camera-driver", "g++")
    device.summary = SIMULATION.replace("camera-driver", "g++")
    device.changes = INSTALL_ROWS.replace("camera-driver", "g++")
    plan = device.call(INSPECT, requirements)
    assert plan["status"] == "missing" and not device.writes
    assert any("g++:arm64" in args for args in device.calls)
    assert all("g++=1:2.0" in args for args in device.calls if "--simulate" in args)
    result = device.call(INSTALL, {**requirements, "digest": plan["digest"]})
    assert result["status"] == "ready"
    command, = device.writes
    assert command[-3:] == ["install", "extra=1.0", "g++=1:2.0"]


def test_rejects_ambiguous_parameters_before_any_query(device):
    for name in ["-y", "a", "name+", "name-", "name++", "g+", "g+++", "g++-", "name:arm64",
                 "foo*", "/tmp/p.deb", "n\ne", "x"*129]:
        device.call(INSPECT, {"requirements": [{**BASIC, "name": name}]}, -32602)
    for constraints in [
        ["=1", "=1"], ["=2-"], ["==2"], [">= 1"], ["<<1\n"], [">>1-2:1"], ["=2147483648:1"],
        ["=1:~bad"], ["=" + "1"*129], ["=1;touch"], [[]], [True], ["="+str(n) for n in range(33)],
    ]:
        device.call(INSPECT, {"requirements": [{**BASIC, "constraints": constraints}]}, -32602)
    for reqs in [[], [BASIC]*129, [BASIC, BASIC], [{**BASIC, "allowChanges": 1}],
                 [{**BASIC, "args": ["--force-yes"]}], [None]]:
        device.call(INSPECT, {"requirements": reqs}, -32602)
    device.call(INSPECT, {**REQUIREMENTS, "digest": DIGEST}, -32602)
    for values in [{}, {"digest": "bad"}, {"digest": DIGEST, "install": []}]:
        device.call(INSTALL, {**REQUIREMENTS, **values}, -32602)
    device.session.transfer = object()
    device.call(INSPECT, REQUIREMENTS, -32054)
    assert not device.calls


def test_pins_full_closure_reuses_satisfied_versions_and_verifies_after_install(device):
    plan = device.call()
    assert plan["status"] == "missing" and plan["architecture"] == "arm64" and not device.writes
    assert plan["install"] == [{"name": "camera-driver", "version": "1:2.0"}, {"name": "extra", "version": "1.0"}]
    assert plan["packages"][0] == {"name": "libbase", "status": "installed", "installed": "2.0-1",
                                  "candidate": "3.0-1"}
    simulations = [args for args in device.calls if "--simulate" in args]
    assert len(simulations) == 2 and simulations[0][-1] == "camera-driver=1:2.0"
    approved = {**REQUIREMENTS, "digest": plan["digest"]}
    result = device.call(INSTALL, approved)
    assert result["status"] == "ready" and result["install"] == [] and device.call() == result
    command, = device.writes
    assert command[-3:] == simulations[1][-3:] == ["install", "camera-driver=1:2.0", "extra=1.0"]
    assert {"--no-remove", "--no-upgrade", "--trivial-only", "--no-install-recommends"} <= set(command)
    device.call(INSTALL, approved, -32051)
    assert len(device.writes) == 1


def test_installed_without_index_and_compatible_hold_use_the_current_version(device):
    device.inventory = NATIVE.replace("ii ", "hi ")
    for policy in ["", "libbase:\n  Installed: 2.0-1\n  Candidate: (none)\n"]:
        device.policy = policy
        result = device.call(INSPECT, {"requirements": [{**BASIC, "constraints": ["=2.0-1"]}]})
        assert result["status"] == "ready"
        assert "candidate" not in result["packages"][0]
    assert not device.writes and not any("--simulate" in argv for argv in device.calls)


@pytest.mark.parametrize(("extra", "constraint", "status"), [
    ("hi \tcamera-driver\tarm64\t1.0\n", ">=2", "held"),
    ("hn \tcamera-driver\tarm64\t\n", ">=2", "held"),
    ("ii \tcamera-driver\tarm64\t1.0\n", ">=2", "conflict"),
    ("ii \tcamera-driver\tarm64\t1:2.1\n", "<=1:2", "conflict"),
    ("", ">>1:2.0", "conflict"),
    ("", "=1:2.0~rc1", "conflict"),
    ("", ">=3:0", "unavailable"),
])
def test_never_replaces_an_existing_package_or_guesses_another_version(device, extra, constraint, status):
    device.inventory += extra
    if status == "unavailable":
        device.policy = ""
    params = {"requirements": [{**CAMERA, "constraints": [constraint]}]}
    plan = device.call(INSPECT, params)
    assert plan["status"] == "blocked" and plan["reason"] and plan["packages"][0]["status"] == status
    device.call(INSTALL, {**params, "digest": plan["digest"]}, -32051)
    assert not device.writes


@pytest.mark.parametrize("case", ["removed", "upgraded", "unconfigured", "unlisted", "duplicate", "foreign",
                                  "broken", "held", "existing", "recalculated", "changed", "truncated"])
def test_fail_closed_on_unsafe_or_incomplete_transitive_plans(device, case):
    if case == "held":
        device.inventory += "hn \textra\tall\t\n"
    elif case == "existing":
        device.inventory += EXTRA
    elif case == "recalculated":
        device.pinned = SIMULATION.replace("1.0 ", "1.1 ")
    else:
        device.summary = {
            "removed": SIMULATION + "Remv libbase [2.0-1]\n",
            "upgraded": SIMULATION.replace("0 upgraded", "1 upgraded"),
            "unconfigured": SIMULATION.replace("Conf extra (1.0 Ubuntu:22.04 [all])\n", ""),
            "unlisted": SIMULATION.replace("2 newly", "3 newly"),
            "duplicate": SIMULATION + "Conf extra (1.0 Ubuntu:22.04 [all])\n",
            "foreign": SIMULATION.replace("[arm64]", "[amd64]"),
            "broken": SIMULATION.replace("Inst extra", "Inst extra [0.8]"),
            "changed": SIMULATION.replace("1:2.0 ", "1:2.1 "),
            "truncated": "private-data\n",
        }[case]
    result = device.call()
    assert result["status"] == "blocked" and result["install"] == [] and result["reason"]
    device.call(INSTALL, {**REQUIREMENTS, "digest": result["digest"]}, -32051)
    assert not device.writes


def test_refuses_unapproved_missing_package_replay_and_drift(device):
    denied = {"requirements": [{**CAMERA, "allowChanges": False}]}
    result = device.call(INSPECT, denied)
    assert result["status"] == "missing"
    device.call(INSTALL, {**denied, "digest": result["digest"]}, -32051)
    device.call(INSTALL, {"requirements": [CAMERA], "digest": result["digest"]}, -32051)
    approved = {**REQUIREMENTS, "digest": device.call()["digest"]}
    for old, new in [("1.0 ", "1.1 "), ("[all]", "[arm64]"), ("Ubuntu:22.04", "private-data")]:
        device.summary = SIMULATION.replace(old, new)
        assert device.call()["digest"] != approved["digest"]
        device.call(INSTALL, approved, -32051)
    device.summary = SIMULATION
    device.inventory += "ii \tother\tall\t1\n"
    device.call(INSTALL, approved, -32051)
    assert not device.writes


def test_dpkg_state_changed_while_apt_was_simulating(device, monkeypatch):
    approved = {**REQUIREMENTS, "digest": device.call()["digest"]}
    original = runner.apt_simulate

    def mutate(*args):
        result = original(*args)
        device.inventory = NATIVE + "ii \tother\tall\t1\n"
        return result

    monkeypatch.setattr(runner, "apt_simulate", mutate)
    device.call(INSTALL, approved, -32051)
    assert not device.writes


@pytest.mark.parametrize("changes", ["", INSTALL_ROWS.replace("1.0", "2.0"),
                                     INSTALL_ROWS.replace("all", "arm64"),
                                     INSTALL_ROWS + "ii \tunexpected\tall\t1\n"])
def test_fails_verification_without_retrying_package_manager(device, changes):
    device.changes = changes
    device.call(INSTALL, {**REQUIREMENTS, "digest": device.call()["digest"]}, -32053)
    assert len(device.writes) == 1


@pytest.mark.parametrize(("code", "message", "error"), [
    (1, b"sudo: a password is required", -32052),
    (100, b"Could not get lock", -32054),
    (100, b"private-data", -32053),
])
def test_fixed_install_argv_stdin_environment_and_redacted_errors(monkeypatch, code, message, error):
    privilege = ("/usr/bin/sudo", "-n", "--preserve-env=DEBIAN_FRONTEND", "--")
    assert not runner.APT_PRIVILEGE or runner.APT_PRIVILEGE == privilege
    command = runner.apt_command({"example": "1"}, simulate=False)

    def fake(argv, **kwargs):
        assert argv == [*privilege, *command]
        assert kwargs["stdin"] == runner.subprocess.DEVNULL and kwargs["cwd"] == "/"
        assert kwargs["env"] == {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C",
                                 "DEBIAN_FRONTEND": "noninteractive"}
        kwargs["stderr"].write(message)
        return SimpleNamespace(returncode=code)

    monkeypatch.setattr(runner, "APT_PRIVILEGE", privilege)
    monkeypatch.setattr(runner.subprocess, "run", fake)
    monkeypatch.setenv("APT_CONFIG", "/tmp/private-data")
    with pytest.raises(runner.AptError) as caught:
        runner.apt_run(command, install=True)
    assert caught.value.code == error and "private-data" not in str(caught.value)
