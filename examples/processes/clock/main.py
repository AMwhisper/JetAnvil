"""Show the SSH host's UTC time and how long this process has been running."""

from datetime import datetime, timezone
from time import monotonic


def main():
    started = monotonic()
    while True:
        now = datetime.now(timezone.utc)
        print(f"Clock · {now:%H:%M:%S} UTC · uptime {monotonic() - started:.1f}s")
        if input("Enter to refresh, q to quit > ").strip().lower() == "q":
            return


if __name__ == "__main__":
    try:
        main()
    except (EOFError, KeyboardInterrupt):
        print()
