"""Load the generated native type support without starting network discovery."""
from rclpy.serialization import deserialize_message, serialize_message
from telemetry_interfaces.msg import Reading


def main():
    data = serialize_message(Reading(value=12.5))
    print("Decoded", deserialize_message(data, Reading))
