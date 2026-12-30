"""Count and send each number to the board project on the same device."""

from argparse import ArgumentParser
from http.client import HTTPConnection, HTTPException
from time import sleep

PORT = 18080


def send(count):
    board = HTTPConnection("127.0.0.1", PORT, timeout=2)
    try:
        board.request("POST", "/count", str(count))
        return "sent to the board" if board.getresponse().status == 200 else "refused by the board"
    except (OSError, HTTPException):
        return "the board is not running"
    finally:
        board.close()


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--every", type=float, default=1, metavar="SECONDS", help="time between two numbers")
    options = parser.parse_args()
    count = 0
    while True:
        count += 1
        print(f"Worker · {count} · {send(count)}", flush=True)
        sleep(options.every)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print()
