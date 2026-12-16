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


def check_hosting(origin):
    root = head(origin, "/")
    assert root.get_content_type() == "text/html"
    assert root["Permissions-Policy"] == "camera=(self), microphone=(), geolocation=()"
    assert root["X-Content-Type-Options"] == "nosniff"

    worker = head(origin, "/detector-worker.js")
    policy = {directive.strip() for directive in worker["Content-Security-Policy"].split(";")}
    assert {"default-src 'none'", "connect-src 'self'", "script-src 'self' 'wasm-unsafe-eval'"} <= policy
    wasm = head(origin, "/vendor/onnxruntime/ort-wasm-simd-threaded.wasm")
    assert wasm.get_content_type() == "application/wasm"
    head(origin, "/models/nanodet-416-int8.onnx")

    try:
        head(origin, "/models/missing-model.onnx")
    except HTTPError as error:
        assert error.code == 404, error.code
    else:
        raise AssertionError("A missing model must return 404")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", nargs="?", default="http://127.0.0.1:3000")
    origin = parser.parse_args().origin.rstrip("/")
    url = urlsplit(origin)
    if url.scheme not in {"http", "https"} or not url.netloc or url.path or url.query or url.fragment:
        parser.error("Use the site origin, without a path or query.")
    check_hosting(origin)
    print(f"Passed: hosting headers, detector assets and missing-model 404 at {origin}.")
