"""Create two independent projects. Never replace an existing directory."""
import argparse
import json
import os
from pathlib import Path
import shutil
import stat
import uuid

HERE = Path(__file__).resolve().parent
SDK = HERE.parents[1] / "python/visualization/jetanvil_viz"
FILES = ("__init__.py", "_access.py", "_child.py", "_controls.py", "_preview.py",
         "_session.py", "_tickets.py", "__main__.py", "_wire.py", "index.html", "parameters.js", "view.css", "view.js")
CPP = HERE.parents[1] / "cpp/visualization"
CPP_FILES = ("CMakeLists.txt", "include/jetanvil_viz/viz.hpp", "src/assets.generated.hpp",
             "include/jetanvil_viz/opencv.hpp", "src/preview.hpp", "src/preview.cpp", "src/jpeg.cpp",
             "src/invitations.cpp", "src/controls.hpp", "src/controls.cpp", "src/fields.hpp", "src/fields.cpp",
             "src/dashboard.hpp", "src/http.cpp", "src/server.cpp", "src/session.cpp", "src/stream_id.hpp")
MAX_BYTES = 64 * 1024 * 1024


def copy_video(source, destination):
    with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as src:
        info = os.fstat(src.fileno())
        if not stat.S_ISREG(info.st_mode) or not 12 < info.st_size <= MAX_BYTES:
            raise ValueError("Choose a local AVI file up to 64 MiB.")
        header = src.read(12)
        if header[:4] != b"RIFF" or header[8:] != b"AVI ":
            raise ValueError("Expected a local AVI file.")
        with destination.open("xb") as out:
            out.write(header)
            remaining = info.st_size - 12
            while remaining:
                chunk = src.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError("Video changed while copying.")
                out.write(chunk)
                remaining -= len(chunk)


def make_video(path):
    """Generate a short non-sensitive test clip without any camera or download."""
    import cv2
    import numpy as np

    out = cv2.VideoWriter(str(path), cv2.CAP_FFMPEG, cv2.VideoWriter_fourcc(*"MJPG"), 10, (480, 270))
    try:
        if not out.isOpened():
            raise ValueError("OpenCV needs FFmpeg with MJPEG encoding support.")
        for index in range(60):
            frame = np.full((270, 480, 3), (64, 40, 24), dtype=np.uint8)
            cv2.circle(frame, (36 + index * 7, 132), 26, (120, 218, 53), -1)
            cv2.putText(frame, f"Replay {index + 1:02} / 60", (22, 241),
                        cv2.FONT_HERSHEY_SIMPLEX, .7, (250, 250, 250), 2)
            out.write(frame)
    finally:
        out.release()


def save(folder, name, document):
    # JSON is valid YAML. Keep setup free of a PyYAML dependency.
    (folder / name).write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")


def cpp_project(root, project_id, name, port, args, local_build):
    for source, dest, files in ((HERE / "cpp", root / "src", ("CMakeLists.txt", name + ".cpp")),
                                (CPP, root / "src/jetanvil_viz", CPP_FILES)):
        for file in files:
            path = source / file
            if not path.is_file() or path.is_symlink() or path.resolve() != path:
                raise ValueError("C++ example or SDK is incomplete.")
            (dest / file).parent.mkdir(parents=True, exist_ok=True)
            if source == HERE / "cpp" and file == "CMakeLists.txt":
                template = path.read_text(encoding="utf-8")
                (dest / file).write_text(template.replace("receiver", name), encoding="utf-8")
            else:
                shutil.copyfile(path, dest / file)
    save(root, "jetanvil.yaml", dict(
        version=2, project=dict(id=project_id, name=name), adapters=dict(cmake={}),
        files=dict(groups=dict(source=dict(include=["src/**"], required=True))),
        dependencies=dict(build=[dict(kind="apt", name=name) for name in ("cmake", "g++", "libjsoncpp-dev")]),
        build=dict(system="cmake", location="local" if local_build else "target", source="src",
                   profile="Release", outputs=["bin/" + name]),
        runtime=dict(type="binary", entry="artifacts/bin/" + name, args=args, restart="never"),
        web=dict(apps=dict(dashboard=dict(name=name.title(), port=port, readiness="http", forward="onRun")))))


def prepare(folder, video=None, controls=False, ports=(5100, 5101), sample=False, cpp_receiver=False,
            cpp_pattern=False, local_build=False):
    if sum((video is not None, sample, cpp_pattern)) > 1:
        raise ValueError("Choose just one source for replay.")
    if len(set(ports)) != 2 or not all(type(p) is int and 1024 <= p <= 65535 for p in ports):
        raise ValueError("Choose two distinct device ports from 1024 to 65535.")
    folder.mkdir(mode=0o700)
    try:
        projects = {}
        for i, name in enumerate(("replay", "receiver")):
            root = folder / name
            project_id = str(uuid.uuid4())
            projects[name] = dict(path=name, projectId=project_id)
            args = ["--port", str(ports[i])]
            if not i:
                args.extend(["--receiver", str(ports[1])])
                if controls:
                    args.append("--controls")
            if (i and cpp_receiver) or (not i and cpp_pattern):
                cpp_project(root, project_id, name, ports[i], args, local_build)
                continue
            directory = root / "jetanvil_viz"
            directory.mkdir(parents=True)
            for file in FILES:
                source = SDK / file
                if not source.is_file() or source.is_symlink():
                    raise ValueError("Source SDK is incomplete.")
                shutil.copyfile(source, directory / file)
            shutil.copyfile(HERE / (name + ".py"), root / "main.py")
            include = ["main.py", "jetanvil_viz/**"]
            if not i and (video is not None or sample):
                if sample:
                    make_video(root / "replay.avi")
                else:
                    copy_video(video, root / "replay.avi")
                include.append("replay.avi")
                args.append("--video")
            save(root, "jetanvil.yaml", dict(
                version=2, project=dict(id=project_id, name=name),
                adapters=dict(python={}), files=dict(groups=dict(source=dict(include=include, required=True))),
                runtime=dict(type="python", entry="main.py", args=args, restart="never"),
                web=dict(apps=dict(dashboard=dict(name=name.title(), port=ports[i],
                                                  readiness="http", forward="onRun")))))
        save(folder, "jetanvil.workspace.yaml", dict(
            version=1, workspace=dict(id=str(uuid.uuid4()), name="visualization-demo"), projects=projects))
    except BaseException:
        shutil.rmtree(folder)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--sample", action="store_true", help="Generate a six-second synthetic test clip.")
    source.add_argument("--video", type=Path, help="Copy one trusted local MJPEG AVI, up to 64 MiB.")
    parser.add_argument("--controls", action="store_true", help="Enable explicit display adjustments.")
    parser.add_argument("--ports", type=int, nargs=2, default=(5100, 5101), metavar=("REPLAY", "RECEIVER"))
    parser.add_argument("--cpp-receiver", action="store_true", help="Use the C++17 dashboard for the receiver.")
    source.add_argument("--cpp", action="store_true", help="Use two C++17 projects and a moving test pattern.")
    parser.add_argument("--local-build", action="store_true", help="Build C++ locally instead of on ARM64.")
    options = parser.parse_args()
    if options.cpp and options.cpp_receiver:
        parser.error("--cpp already includes the C++ receiver.")
    if options.local_build and not (options.cpp or options.cpp_receiver):
        parser.error("--local-build requires --cpp or --cpp-receiver.")
    prepare(options.directory, options.video, options.controls, options.ports, options.sample,
            cpp_receiver=options.cpp or options.cpp_receiver, cpp_pattern=options.cpp, local_build=options.local_build)
