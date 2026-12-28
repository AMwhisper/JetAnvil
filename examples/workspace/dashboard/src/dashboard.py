"""Offline import fixture. No services or devices are started."""
from metrics_interfaces.msg import Metric


def label(metric: Metric) -> str:
    return f"{metric.name}: {metric.value}"
