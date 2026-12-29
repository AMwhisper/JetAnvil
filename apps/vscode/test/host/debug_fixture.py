"""Optional local adapter paths for the private SSH relay, never accepted by the extension."""
import json
import os
from pathlib import Path


def debug_resources(resources, env):
    if not all(os.access("/usr/bin/" + name, os.X_OK) for name in ("g++", "cmake")):
        raise ValueError("Install CMake and g++ to build the local debug probe.")
    libs = env.pop("JETANVIL_TEST_DEBUGPY_LIBS", None)
    lldb = env.pop("JETANVIL_TEST_LLDB", None)
    library = env.pop("JETANVIL_TEST_LLDB_LIBS", None)
    if not any((libs, lldb, library)):
        return resources  # Use the stock Runner when both adapters are already installed.

    # Only the relay sees these opt-in executable paths. Check the original VSIX bundle
    # byte for byte before substituting adapter discovery, as in the private APT test.
    expected = resources[2]
    source = expected["runner"]
    signature = "def debug_command(python, env):\n"
    if source.count(signature) != 1:
        raise ValueError("Missing the Runner adapter discovery function.")
    overrides = ""
    if libs:
        if not Path(libs).is_absolute() or not (Path(libs) / "debugpy/adapter/__main__.py").is_file():
            raise ValueError("JETANVIL_TEST_DEBUGPY_LIBS must contain debugpy/adapter.")
        program = (f"import runpy, sys; sys.path.insert(0, {libs!r}); "
                   "runpy.run_module('debugpy.adapter', run_name='__main__')")
        overrides += f"    if python:\n        return [python, '-I', '-B', '-c', {program!r}]\n"
    if library and (not lldb or not Path(library).is_absolute() or not Path(library).is_dir() or ":" in library):
        raise ValueError("Set JETANVIL_TEST_LLDB and one absolute JETANVIL_TEST_LLDB_LIBS directory.")
    if lldb:
        if not Path(lldb).is_absolute() or not Path(lldb).is_file() or not os.access(lldb, os.X_OK):
            raise ValueError("JETANVIL_TEST_LLDB must be an absolute path to an executable LLDB adapter.")
        overrides += "    if not python:\n"
        if library:
            overrides += f"        env['LD_LIBRARY_PATH'] = {library!r}\n"
        overrides += f"        return [{lldb!r}]\n"
    patched = source.replace(signature, signature + overrides)
    return (*resources, (json.dumps({**expected, "runner": patched}) + "\n").encode())
