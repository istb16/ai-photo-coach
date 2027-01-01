"""Check static hosting headers and detector assets on a release URL."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import model_host

LONG_CACHE = "public, max-age=31536000, immutable"
LARGEST_CACHED_FILE = 5_000_000
# The WASM file in the npm package of ONNX Runtime Web 1.31.1, before it is split.
RUNTIME_SHA256 = "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d"
WORKER_MODULES = (
    "/blur-model.js", "/boxes.js", "/model-files.js", "/model-session.js", "/object-model.js", "/face-model.js", "/face-points.js", "/outline-model.js",
    "/people-model.js", "/tap-model.js",
    "/outline-comparison.js", "/plush-finder.js", "/name-model.js",
    "/onnx-runtime.js", "/patch-fill.js", "/piece-fill.js", "/smallest-cut.js", "/photo-colors.js", "/repair-models.js",
)
STATED_LIMIT_MB = 30
# Repairing an old photo loads the models for scratches, colors and faces.
STATED_REPAIR_MB = 40
CACHED_FILES = [
    rule["source"] for rule in json.loads((ROOT / "firebase.json").read_text(encoding="utf-8"))["hosting"]["headers"]
    if {"key": "Cache-Control", "value": LONG_CACHE} in rule["headers"]
]


def check_cached_names():
    """Browsers keep these files for a year, so new contents need a new name."""
    site = ROOT / "prototype"
    models = {f"/models/{path.name}" for path in (site / "models").iterdir() if path.suffix in {".onnx", ".bin"}}
    runtime = {f"/{path.relative_to(site)}" for path in (site / "vendor/onnxruntime").glob("*/*")}
    assert set(CACHED_FILES) == models | runtime, set(CACHED_FILES) ^ (models | runtime)
    for path in CACHED_FILES:
        size = (site / path[1:]).stat().st_size
        assert size <= LARGEST_CACHED_FILE, f"{path} has {size} bytes; scripts/split_runtime.py splits large files"
    for path in models:
        digest = hashlib.sha256((site / path[1:]).read_bytes()).hexdigest()
        assert path.endswith(f".{digest[:8]}{Path(path).suffix}"), f"{path} must carry {digest[:8]}, the start of its SHA-256"
    # Taking out noise and bringing out detail load one file of their own each, and the page states their size.
    alone = [path for path in models if path.endswith(".bin")]
    assert {round((site / path[1:]).stat().st_size / 1e6) for path in alone} == {2}, alone
    # The other features share files. The page states one limit for all of them, with room for new models.
    def size_of(*parts):
        return sum((site / path[1:]).stat().st_size for path in CACHED_FILES if any(part in path for part in parts))

    repair = size_of("/scratches-", "/colors-")
    eraser = size_of("/background-")
    total = size_of("") - size_of(*alone) - repair - eraser
    assert size_of("/vendor/") + eraser <= STATED_LIMIT_MB * 1e6, eraser
    assert STATED_LIMIT_MB * 1e6 < size_of("/vendor/", "/faces.", "/near-faces.", "/face-points.") + repair <= STATED_REPAIR_MB * 1e6, repair
    assert total <= STATED_LIMIT_MB * 1e6, f"The page says at most {STATED_LIMIT_MB} MB, but the features load {total} bytes"
    for page in ("index.html", "camera-subject.js", "photo-advice.js", "messages-en.js"):
        stated = set(re.findall(r"(\d+) MB", (site / page).read_text(encoding="utf-8")))
        expected = {str(STATED_LIMIT_MB)} | ({"2", str(STATED_REPAIR_MB)} if page in ("index.html", "messages-en.js") else set())
        assert stated == expected, f"{page} says {stated} MB instead of {expected}"
    versions = {path.split("/")[3] for path in runtime}
    assert len(versions) == 1, versions
    version = versions.pop()
    script = (site / f"vendor/onnxruntime/{version}/ort.wasm.min.isolated.mjs").read_text(encoding="utf-8")
    assert f"ONNX Runtime Web v{version}\n" in script, f"The runtime is not version {version}"
    parts = sorted((site / f"vendor/onnxruntime/{version}").glob("*.bin"))
    digest = hashlib.sha256(b"".join(part.read_bytes() for part in parts)).hexdigest()
    assert digest == RUNTIME_SHA256, f"The parts of the runtime join to {digest}"


def head(origin, path):
    request = Request(origin + path, method="HEAD")
    with urlopen(request, timeout=15) as response:
        assert response.status == 200, (path, response.status)
        assert response.url == request.full_url, (path, response.url)
        return response.headers


def models_origin(origin):
    """Where the app at this address loads its large files from. Empty when they are beside the app."""
    with urlopen(origin + "/model-files.js", timeout=15) as response:
        return model_host.configured_host(response.read().decode())


def cache_control(origin, path):
    try:
        return head(origin, path)["Cache-Control"]
    except HTTPError as error:
        return error.headers["Cache-Control"]


def check_not_served(origin, path):
    try:
        head(origin, path)
    except HTTPError as error:
        assert error.code == 404, (path, error.code)
    else:
        raise AssertionError(f"{path} must return 404")


def check_hosting(origin):
    root = head(origin, "/")
    assert root.get_content_type() == "text/html"
    assert root["Permissions-Policy"] == "camera=(self), microphone=(), geolocation=()"
    assert root["X-Content-Type-Options"] == "nosniff"
    assert "no-cache" in {value.strip() for value in root.get("Cache-Control", "").split(",")}

    # The browser gives the detector several CPU cores only when the page and all its workers carry these headers.
    for path in ("/", "/index.html"):
        page = head(origin, path)
        assert page["Content-Security-Policy"] == "frame-ancestors 'none'", path
        assert page["Cross-Origin-Opener-Policy"] == "same-origin", path
        assert page["Cross-Origin-Embedder-Policy"] == "require-corp", path
    # Safari also asks for the header on every module that a worker imports.
    runtime = [path for path in CACHED_FILES if path.endswith(".mjs")]
    for path in ("/detector-worker.js", "/detail-worker.js", "/repair-worker.js", "/gpu-network.js", "/night-worker.js", *WORKER_MODULES, *runtime):
        assert head(origin, path)["Cross-Origin-Embedder-Policy"] == "require-corp", path
    threads = next(path for path in runtime if "threaded" in path)
    for path in ("/night-worker.js", threads):
        assert "default-src 'none'" in head(origin, path)["Content-Security-Policy"], path
    metrics = head(origin, "/guides/metrics.html")
    assert metrics["Content-Security-Policy"] == "frame-ancestors https://aipc.tk3.biz"
    assert "noindex" in metrics["X-Robots-Tag"]
    assert metrics["Referrer-Policy"] == "no-referrer"

    models = models_origin(origin)
    sources = f"connect-src 'self' {models}".strip()
    for path in ("/detector-worker.js", "/repair-worker.js"):
        policy = {directive.strip() for directive in head(origin, path)["Content-Security-Policy"].split(";")}
        assert {"default-src 'none'", sources, "script-src 'self' 'wasm-unsafe-eval'"} <= policy, path
    detail = head(origin, "/detail-worker.js")["Content-Security-Policy"]
    assert "default-src 'none'" in detail and f"{sources};" in detail and "eval" not in detail, detail
    for path in CACHED_FILES:
        assert head(origin, path)["Cache-Control"] == LONG_CACHE, path
    # These keep their names when they change, so browsers must ask again.
    for path in ("/detector-worker.js", "/detail-worker.js", "/repair-worker.js", "/gpu-network.js", *WORKER_MODULES, "/models/missing-model.onnx"):
        assert cache_control(origin, path) == "no-cache", path

    if models:
        model_host.check(ROOT, models)

    head(origin, "/models/LICENSE.txt")
    head(origin, "/models/LICENSE-mediapipe.txt")
    head(origin, "/vendor/onnxruntime/ThirdPartyNotices.txt")
    head(origin, "/vendor/noto-sans-jp/LICENSE.txt")
    head(origin, "/vendor/shippori-mincho/LICENSE.txt")

    for path in ("/models/missing-model.onnx", "/firebase.json", "/.github/workflows/deploy.yml",
                 "/docs/verification/free-release.md", "/tests/check_photo_privacy.py"):
        check_not_served(origin, path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", nargs="?", default="http://127.0.0.1:3000")
    origin = parser.parse_args().origin.rstrip("/")
    url = urlsplit(origin)
    if url.scheme not in {"http", "https"} or not url.netloc or url.path or url.query or url.fragment:
        parser.error("Use the site origin, without a path or query.")
    check_cached_names()
    check_hosting(origin)
    print(f"Passed: hosting headers, detector assets, licenses and unpublished paths at {origin}.")
