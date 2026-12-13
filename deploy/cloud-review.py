#!/usr/bin/python3 -I
"""Separate forced SSH entry point. Never invoke the release dispatcher."""
from pathlib import Path
import subprocess
import sys

TOOLS = Path("/usr/local/libexec/recipeboibot-release-tools")


def review(contour):
    # Only a pre-installed admin-owned program can reach the databases.
    container, platform = {"production": ("recipeboibot", "telegram"),
                           "max": ("recipeboibot-max", "max")}[contour]
    with (TOOLS / "deploy/daily-review.mjs").open("rb") as program:
        subprocess.run(["docker", "exec", "-i", "-w", "/app", container,
                        "node", "--input-type=module", "-", platform],
                       stdin=program, check=True, timeout=30, stderr=subprocess.DEVNULL)


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ("review production", "review max"):
        raise ValueError("Expected one daily review command")
    review(sys.argv[1].split()[1])


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError):
        print("Daily review unavailable", file=sys.stderr)
        sys.exit(1)
