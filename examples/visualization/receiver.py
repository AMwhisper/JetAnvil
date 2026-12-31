"""Synthetic comm_node role. Count loopback messages without using serial hardware."""
import argparse
import socket
import struct
import time

import jetanvil_viz as viz


def run(port):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp, viz.start(
            port=port, title="comm_node") as dashboard:
        if not dashboard.active:
            raise SystemExit(1)
        udp.bind(("127.0.0.1", port))
        udp.settimeout(.1)
        received = last = 0
        next_update = 0
        while dashboard.active:
            try:
                packet, peer = udp.recvfrom(9)
                if peer[0] != "127.0.0.1":
                    packet = b""
            except TimeoutError:
                packet = b""
            if len(packet) == 8:
                number, = struct.unpack("!Q", packet)
                if 0 < number <= 2**53 - 1:
                    received += 1
                    last = number
            now = time.monotonic()
            if now >= next_update:
                dashboard.value("received", received, label="Messages received")
                dashboard.value("last", last, label="Latest frame number")
                next_update = now + .1
        raise SystemExit(dashboard.error or "Dashboard stopped.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5101)
    run(parser.parse_args().port)
