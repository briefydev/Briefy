"""Print the lines read from standard input, sorted."""
import sys


def sort_lines(lines):
    return sorted(lines)


def main(argv):
    lines = sys.stdin.read().splitlines()
    for line in sort_lines(lines):
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
