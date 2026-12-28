"""Keep a count in memory so restarting the process visibly resets it."""


def main():
    count = 0
    while True:
        print(f"Counter · {count}")
        command = input("Enter to increment, r to reset, q to quit > ").strip().lower()
        if command == "q":
            return
        if command == "r":
            count = 0
        elif not command:
            count += 1


if __name__ == "__main__":
    try:
        main()
    except (EOFError, KeyboardInterrupt):
        print()
