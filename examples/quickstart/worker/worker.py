"""Count once a second and send the number to the board project on the same device."""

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
    count = 0
    while True:
        count += 1
        print(f"Worker · {count} · {send(count)}", flush=True)
        sleep(1)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print()
