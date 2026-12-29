"""Add the pages that measure the app on a real phone to a copy of the site that is only for previews.

The pages in tests/device are not part of the released app. This copies them to prototype/device, and gives them the
headers that let a page use several CPU cores. Run it on a separate checkout, because it changes firebase.json.

    python3 scripts/prepare_preview.py path/to/checkout
"""
import argparse
import json
from pathlib import Path
import shutil

ISOLATED = [
    {"key": "Cross-Origin-Opener-Policy", "value": "same-origin"},
    {"key": "Cross-Origin-Embedder-Policy", "value": "require-corp"},
]


def prepare(checkout):
    pages = checkout / "tests/device"
    if not pages.is_dir():
        return []
    shutil.copytree(pages, checkout / "prototype/device")
    names = sorted(path.relative_to(pages).as_posix() for path in pages.rglob("*") if path.is_file())
    settings = checkout / "firebase.json"
    hosting = json.loads(settings.read_text(encoding="utf-8"))
    hosting["hosting"]["headers"] += [{"source": f"/device/{name}", "headers": ISOLATED} for name in names]
    settings.write_text(json.dumps(hosting, indent=2) + "\n", encoding="utf-8")
    return names


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("checkout", type=Path)
    for name in prepare(parser.parse_args().checkout):
        print(f"/device/{name}")
