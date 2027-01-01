"""Check the active ROS environment without creating nodes or opening devices."""

import json
import os
from pathlib import Path
import sys
import time
import traceback


def main():
    home = Path.home()
    member = sys.argv[1]
    try:
        from ament_index_python.packages import get_package_prefix
        from rclpy.serialization import deserialize_message, serialize_message
        from rosidl_runtime_py.utilities import get_message

        name = (home / "probe-message").read_text()
        message = get_message(name)
        data = serialize_message(message())
        decoded = deserialize_message(data, message)
        assert isinstance(decoded, message)
        report = {
            "pid": os.getpid(),
            "prefix": get_package_prefix(name.split("/")[0]),
            "domain": os.environ["ROS_DOMAIN_ID"],
            "distribution": os.environ["ROS_DISTRO"],
            "message": name,
            "size": len(data),
        }
        if member == "node":
            # Only the environment of the project has this one. NumPy comes with ROS 2.
            import ja_fixture
            import numpy

            report.update(python=sys.executable, fixture=ja_fixture.version, numpy=numpy.__file__)
    except Exception:
        report = {"error": traceback.format_exc()}

    temp = home / ("ros-" + member + ".tmp")
    temp.write_text(json.dumps(report))
    temp.replace(home / ("ros-" + member + ".json"))
    if "error" not in report:
        time.sleep(120)


if __name__ == "__main__":
    main()
