"""Check static hosting headers and detector assets on a release URL."""
import argparse
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def head(origin, path):
    request = Request(origin + path, method="HEAD")
    with urlopen(request, timeout=15) as response:
        assert response.status == 200, (path, response.status)
        assert response.url == request.full_url, (path, response.url)
        return response.headers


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

    assert root["Content-Security-Policy"] == "frame-ancestors 'none'"
    assert head(origin, "/index.html")["Content-Security-Policy"] == "frame-ancestors 'none'"
    metrics = head(origin, "/guides/metrics.html")
    assert metrics["Content-Security-Policy"] == "frame-ancestors https://aipc.tk3.biz"
    assert "noindex" in metrics["X-Robots-Tag"]
    assert metrics["Referrer-Policy"] == "no-referrer"

    worker = head(origin, "/detector-worker.js")
    policy = {directive.strip() for directive in worker["Content-Security-Policy"].split(";")}
    assert {"default-src 'none'", "connect-src 'self'", "script-src 'self' 'wasm-unsafe-eval'"} <= policy
    assert "default-src 'none'" in head(origin, "/night-worker.js")["Content-Security-Policy"]
    wasm = head(origin, "/vendor/onnxruntime/ort-wasm-simd-threaded.wasm")
    assert wasm.get_content_type() == "application/wasm"
    head(origin, "/models/nanodet-416-int8.onnx")
    head(origin, "/models/yunet-2026may.onnx")
    head(origin, "/models/u2netp-160.onnx")

    head(origin, "/models/LICENSE.txt")
    head(origin, "/models/LICENSE-yunet.txt")
    head(origin, "/models/LICENSE-u2net.txt")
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
    check_hosting(origin)
    print(f"Passed: hosting headers, detector assets, licenses and unpublished paths at {origin}.")
