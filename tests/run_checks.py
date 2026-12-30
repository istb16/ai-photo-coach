"""Run the browser checks side by side and print the output of each one as it ends. Start serve.py first."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import subprocess
import sys
from time import monotonic

TESTS = Path(__file__).resolve().parent
# These run in Chromium with the others, and once more in WebKit.
ALSO_IN_WEBKIT = (
    "check_instagram_outputs.py", "check_photo_detail.py", "check_photo_look.py", "check_photo_face.py", "check_background_blur.py",
)


def run(command):
    started = monotonic()
    result = subprocess.run([sys.executable, *command], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return result, monotonic() - started


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("names", nargs="*", help="Parts of file names, to run only those checks.")
    # More at once would slow the simulated camera down, and with it the checks that watch the time.
    parser.add_argument("--jobs", type=int, default=3)
    args = parser.parse_args()
    checks = [[str(path)] for path in sorted(TESTS.glob("check_*.py"))]
    checks += [[str(TESTS / "verify_detector_runtime.py"), "--browser", name] for name in ("chromium", "webkit")]
    checks += [[str(TESTS / name), "--browser", "webkit"] for name in ALSO_IN_WEBKIT]
    checks = [check for check in checks if not args.names or any(name in Path(check[0]).name for name in args.names)]
    failed = []
    with ThreadPoolExecutor(args.jobs) as pool:
        running = {pool.submit(run, check): " ".join([Path(check[0]).name, *check[1:]]) for check in checks}
        for done in as_completed(running):
            result, seconds = done.result()
            name = running[done]
            print(f"== {name}: {'failed' if result.returncode else 'passed'} in {seconds:.0f} s\n{result.stdout}", flush=True)
            if result.returncode:
                failed.append(name)
    print(f"{len(checks) - len(failed)} of {len(checks)} passed.", *(f"Failed: {name}" for name in failed), sep="\n")
    sys.exit(bool(failed) or not checks)


if __name__ == "__main__":
    main()
