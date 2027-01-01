"""Run the browser checks side by side and print the output of each one as it ends. Start serve.py first."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import subprocess
import sys
from time import monotonic

TESTS = Path(__file__).resolve().parent
# These run in Chromium with the others, and once more in WebKit.
ALSO_IN_WEBKIT = ("check_probe.py",
    "check_instagram_outputs.py", "check_photo_detail.py", "check_photo_repair.py", "check_photo_look.py",
    "check_photo_face.py", "check_background_blur.py", "check_exposure_drawing.py", "verify_detector_runtime.py",
    "check_model_host.py",
)
# Rough seconds on GitHub. The longest start first and are spread over the shards, so a stale number only costs time.
SECONDS = {
    "check_camera_settings.py": 84, "check_composition_subjects.py": 75, "check_english_app.py": 62,
    "check_advice_guide.py": 60, "check_public_guides.py": 58, "check_photo_review.py": 46,
    "check_camera_suggestions.py": 43, "check_camera_return.py": 40, "verify_detector_runtime.py": 38,
    "check_camera_controls.py": 33, "check_photo_practice.py": 32, "check_night_mode.py": 31,
    "check_photo_entry.py": 29, "check_composition.py": 28, "check_photo_look.py": 28, "check_instagram_outputs.py": 27,
    "check_release_fallbacks.py": 25, "check_ios_save.py": 24, "check_model_cache.py": 21,
    "check_memory_receipt.py": 21, "check_photo_detail.py": 21, "check_photo_face.py": 21, "check_photo_repair.py": 30,
}
OTHER_SECONDS = 12


def all_checks():
    """Every check as its file name and browser, the longest first."""
    names = [path.name for path in TESTS.glob("check_*.py")] + ["verify_detector_runtime.py"]
    return [("check_probe.py", "webkit")]
    checks = [(name, "chromium") for name in names] + [(name, "webkit") for name in ALSO_IN_WEBKIT]
    return sorted(checks, key=lambda check: (-expected_seconds(check), check))


def expected_seconds(check):
    return SECONDS.get(check[0], OTHER_SECONDS)


def shard_of(checks, number, count):
    """One of `count` parts that take about as long as each other. Together they hold every check once."""
    shards = [[] for _ in range(count)]
    for check in checks:
        min(shards, key=lambda shard: sum(map(expected_seconds, shard))).append(check)
    return shards[number - 1]


def shard_argument(text):
    number, count = map(int, text.split("/"))
    if not 1 <= number <= count:
        raise ValueError(text)
    return number, count


def command_for(check):
    name, browser = check
    # Only the checks that run in both take a browser.
    return [str(TESTS / name), *(["--browser", browser] if name in ALSO_IN_WEBKIT else [])]


def run(command):
    started = monotonic()
    result = subprocess.run([sys.executable, *command], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return result, monotonic() - started


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("names", nargs="*", help="Parts of file names, to run only those checks.")
    # More at once would slow the simulated camera down, and with it the checks that watch the time.
    parser.add_argument("--jobs", type=int, default=3)
    parser.add_argument("--browser", choices=("chromium", "webkit"), help="Run only the checks in this browser.")
    parser.add_argument("--shard", type=shard_argument, metavar="1/4", help="Run only this part, to share the checks among machines.")
    args = parser.parse_args()
    checks = [check for check in all_checks() if args.browser in (None, check[1])
              and (not args.names or any(name in check[0] for name in args.names))]
    if args.shard:
        checks = shard_of(checks, *args.shard)
    failed = []
    with ThreadPoolExecutor(args.jobs) as pool:
        running = {pool.submit(run, command_for(check)): f"{check[0]} in {check[1]}" for check in checks}
        for done in as_completed(running):
            result, seconds = done.result()
            name = running[done]
            print(f"== {name}: {'failed' if result.returncode else 'passed'} in {seconds:.0f} s\n{result.stdout}", flush=True)
            if result.returncode:
                failed.append(name)
    print(f"{len(checks) - len(failed)} of {len(checks)} passed.", *(f"Failed: {name}" for name in failed), sep="\n")
    sys.exit(bool(failed))


if __name__ == "__main__":
    main()
