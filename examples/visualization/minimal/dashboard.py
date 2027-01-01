"""Place this file next to jetanvil_viz. Use Add Web Application with device port 5100 and path /."""
# ROS 2 Python packages: put jetanvil_viz next to setup.py, merge these entries into
# your existing setup(...) arguments, then rebuild with colcon.
# packages=[package_name, "jetanvil_viz"],
# package_data={"jetanvil_viz": ["*.html", "*.css", "*.js"]},

import time

import jetanvil_viz as viz

with viz.start(port=5100, title="Python demo") as dashboard:
    if not dashboard.active:
        raise SystemExit(dashboard.error)
    for tick in range(600):
        dashboard.value("tick", tick)
        time.sleep(0.1)
