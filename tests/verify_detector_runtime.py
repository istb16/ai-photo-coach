"""Run the real detector worker on synthetic frames without camera permission."""
import argparse
import os
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def verify_runtime(browser, url):
    context = browser.new_context()
    requests = []

    def record_request(request):
        if urlsplit(request.url).scheme in {"http", "https"}:
            requests.append(request.url)

    context.on("request", record_request)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    ready = page.evaluate("""async () => {
        const worker = new Worker("detector-worker.js", {type: "module"});
        window.detectorFixture = worker;
        window.sendDetectorFixture = (message, transfer = []) => new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("Detector did not respond")), 30000);
            worker.onmessage = ({data}) => {
                clearTimeout(timeout);
                resolve(data);
            };
            worker.onerror = event => {
                clearTimeout(timeout);
                reject(new Error(event.message || "Detector worker failed"));
            };
            worker.postMessage(message, transfer);
        });
        return window.sendDetectorFixture({type: "init"});
    }""")
    assert ready == {"type": "ready"}, ready
    requests_before_offline = len(requests)
    context.set_offline(True)
    for fill in (64, 173):
        result = page.evaluate("""fill => {
            const size = 416;
            const pixels = new Uint8ClampedArray(size * size * 4);
            pixels.fill(fill);
            const {buffer} = pixels;
            const content = {x: 0, y: 0, width: size, height: size};
            return window.sendDetectorFixture({type: "frame", buffer, content}, [buffer]);
        }""", fill)
        assert result["type"] == "result" and isinstance(result.get("subjects"), list), result

    assert len(requests) == requests_before_offline, requests[requests_before_offline:]
    assert all(urlsplit(request).netloc == urlsplit(url).netloc for request in requests), requests
    page.evaluate("window.detectorFixture.terminate()")
    context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    parser.add_argument("--browser", choices=("chromium", "webkit"), default="webkit")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        engine = getattr(playwright, args.browser)
        executable = os.environ.get("CHROMIUM_PATH") if args.browser == "chromium" else None
        browser = engine.launch(executable_path=executable)
        verify_runtime(browser, args.url)
        browser.close()
    print(f"{args.browser}: real detector initialization and two offline inferences passed.")
