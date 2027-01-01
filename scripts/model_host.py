"""Put the large files of the models and the runtime on Cloudflare Pages, and make a copy of the app load them there.

The files are the .onnx and .bin files that firebase.json lets browsers keep for a year. The action in
.github/actions/publish-models runs these steps for releases and previews:

    python3 scripts/model_host.py project              # print the address, and create the project the first time
    python3 scripts/model_host.py collect . /tmp/out   # gather the files to upload
    python3 scripts/model_host.py check . https://...  # compare what the address serves with the files here
    python3 scripts/model_host.py configure . https://...  # changes the checkout, so never commit the result

`project` reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

PROJECT = "aipc-models"
LONG_CACHE = {"key": "Cache-Control", "value": "public, max-age=31536000, immutable"}
LICENSES = ("models/*.txt", "vendor/onnxruntime/*.txt", "THIRD-PARTY.md")
HOST_SETTING = re.compile(r'^const modelHost = "([^"]*)";$', re.MULTILINE)
OWN_SITE = "connect-src 'self'"
MISSING_PAGE = """<!doctype html>
<meta charset="utf-8">
<title>AI Photo Coach</title>
<p>This address only holds model files for <a href="https://aipc.tk3.biz/">AI Photo Coach</a>.
"""


def large_files(checkout):
    """The paths of the files that the app loads from the other host."""
    hosting = json.loads((checkout / "firebase.json").read_text(encoding="utf-8"))["hosting"]
    return [rule["source"] for rule in hosting["headers"]
            if LONG_CACHE in rule["headers"] and rule["source"].endswith((".onnx", ".bin"))]


def is_runtime(path):
    return path.startswith("/vendor/")


def collect(checkout, output):
    site = checkout / "prototype"
    # Each file is named here, because a rule for a folder could also keep a missing file missing for a year.
    rules = ["/*\n  Access-Control-Allow-Origin: *\n  X-Robots-Tag: noindex"]
    for path in large_files(checkout):
        copy(site, output, path[1:])
        rule = f"{path}\n  Cache-Control: {LONG_CACHE['value']}"
        # Cloudflare compresses this type, which makes the parts of the runtime a quarter of their size, but not plain bytes.
        rules.append(f"{rule}\n  Content-Type: application/wasm" if is_runtime(path) else rule)
    for pattern in LICENSES:
        for path in site.glob(pattern):
            copy(site, output, path.relative_to(site))
    (output / "_headers").write_text("\n".join(rules) + "\n", encoding="utf-8")
    # Without this page, a missing file would be answered with status 200.
    (output / "404.html").write_text(MISSING_PAGE, encoding="utf-8")


def copy(site, output, name):
    (output / name).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(site / name, output / name)


def configured_host(script):
    """The address in the text of model-files.js, which is empty unless `configure` has set it."""
    return HOST_SETTING.search(script)[1]


def configure(checkout, origin):
    if not re.fullmatch(r"https://[a-z0-9.-]+\.pages\.dev|http://127\.0\.0\.1:\d+", origin):
        raise ValueError(f"This is not an address on Cloudflare Pages: {origin}")
    script = checkout / "prototype/model-files.js"
    text, settings = HOST_SETTING.subn(f'const modelHost = "{origin}";', script.read_text(encoding="utf-8"))
    hosting = checkout / "firebase.json"
    rules = hosting.read_text(encoding="utf-8")
    # Three workers load models.
    if settings != 1 or rules.count(f"{OWN_SITE};") != 3:
        raise ValueError("Expected one address in model-files.js and three policies in firebase.json.")
    script.write_text(text, encoding="utf-8")
    hosting.write_text(rules.replace(f"{OWN_SITE};", f"{OWN_SITE} {origin};"), encoding="utf-8")


def check(checkout, origin):
    """Every file must arrive unchanged, stay in the browser and be open to the app's own address."""
    for path in large_files(checkout):
        with urlopen(Request(origin + path, headers={"User-Agent": "aipc-check"}), timeout=60) as response:
            assert response.read() == (checkout / "prototype" / path[1:]).read_bytes(), f"{path} differs"
            assert response.headers["Access-Control-Allow-Origin"] == "*", (path, response.headers.items())
            assert response.headers["Cache-Control"] == LONG_CACHE["value"], (path, response.headers.items())
        if is_runtime(path):
            request = Request(origin + path, headers={"User-Agent": "aipc-check", "Accept-Encoding": "br, gzip"})
            with urlopen(request, timeout=60) as response:
                assert response.headers["Content-Encoding"] in {"br", "gzip"}, f"{path} is not compressed"
    try:
        urlopen(Request(f"{origin}/models/missing-model.onnx", headers={"User-Agent": "aipc-check"}), timeout=60).close()
    except HTTPError as error:
        assert error.code == 404 and "immutable" not in (error.headers["Cache-Control"] or ""), error.headers.items()
    else:
        raise AssertionError("A missing file must return 404")


def check_when_ready(checkout, origin):
    """A new upload can take a moment to appear."""
    for delay in (5, 10, 20, 40):
        try:
            return check(checkout, origin)
        except (AssertionError, URLError, OSError) as error:
            print(f"{type(error).__name__}: {error}\nTrying again in {delay} s.", flush=True)
            time.sleep(delay)
    return check(checkout, origin)


def call_cloudflare(path, body=None):
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"].strip()
    request = Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/pages/projects{path}",
        data=json.dumps(body).encode() if body else None,
        headers={"Authorization": f"Bearer {os.environ['CLOUDFLARE_API_TOKEN'].strip()}", "Content-Type": "application/json"},
    )
    with urlopen(request, timeout=30) as response:
        return json.load(response)["result"]


def project_address():
    try:
        project = call_cloudflare(f"/{PROJECT}")
    except HTTPError as error:
        if error.code != 404:
            raise SystemExit(f"Cloudflare answered {error.code}: {error.read().decode(errors='replace')}")
        try:
            project = call_cloudflare("", {"name": PROJECT, "production_branch": "main"})
        except HTTPError as refusal:
            raise SystemExit(f"Cloudflare did not create the project, {refusal.code}: {refusal.read().decode(errors='replace')}")
    # If someone else already has the name, Cloudflare adds letters to the address.
    return project["subdomain"]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    steps = parser.add_subparsers(dest="step", required=True)
    steps.add_parser("project")
    for name, other in (("collect", "output"), ("check", "origin"), ("configure", "origin")):
        step = steps.add_parser(name)
        step.add_argument("checkout", type=Path)
        step.add_argument(other, type=Path if other == "output" else str)
    args = parser.parse_args()
    if args.step == "project":
        print(project_address())
    elif args.step == "collect":
        collect(args.checkout, args.output)
    elif args.step == "check":
        check_when_ready(args.checkout, args.origin)
    else:
        configure(args.checkout, args.origin)


if __name__ == "__main__":
    main()
