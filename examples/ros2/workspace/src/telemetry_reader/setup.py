from setuptools import setup

setup(
    name="telemetry_reader",
    version="1.0.0",
    packages=["telemetry_reader"],
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/telemetry_reader"]),
        ("share/telemetry_reader", ["package.xml"]),
    ],
    entry_points={"console_scripts": ["check_reading=telemetry_reader.check:main"]},
)
