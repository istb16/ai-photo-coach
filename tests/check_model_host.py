"""Check that a configured app loads its models from the other host, and from its own site when that host fails."""
from functools import partial
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from browser_support import SOFTWARE_GPU, open_browser, parse_arguments
from check_model_cache import IMPROVE
from verify_detector_runtime import EVALUATION, detect, start_worker

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
import model_host
from serve import SiteHandler


def read_headers_file(path):
    """The rules of a Cloudflare Pages _headers file, in the form of firebase.json."""
    rules = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith(" "):
            key, value = line.strip().split(": ", 1)
            rules[-1]["headers"].append({"key": key, "value": value})
        else:
            rules.append({"source": "**" if line == "/*" else line, "headers": []})
    return rules


def serve(folder, rules, broken=None):
    """Start a server, and return it with the list of the paths that it is asked for."""
    requested = []

    class Handler(SiteHandler):
        def do_GET(self):
            if broken and broken["now"]:
                self.send_error(503)
            else:
                super().do_GET()

        def log_request(self, *_):
            requested.append(self.path)

        def log_error(self, *_):
            pass

    Handler.rules = rules
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=folder))
    Thread(target=server.serve_forever, daemon=True).start()
    return server, requested


def check_uploaded_files(uploaded):
    files = {f"/{path.relative_to(uploaded).as_posix()}" for path in uploaded.rglob("*") if path.is_file()}
    large = set(model_host.large_files(ROOT))
    assert large and {path for path in files if path.endswith((".onnx", ".bin", ".mjs"))} == large
    assert {"/_headers", "/404.html", "/THIRD-PARTY.md", "/models/LICENSE.txt", "/vendor/onnxruntime/LICENSE.txt"} <= files
    # Cloudflare Pages reads at most 100 rules.
    assert len(read_headers_file(uploaded / "_headers")) <= 100


def use_models(browser, name, url):
    """Use the runtime with three of the models, and in Chromium one that runs on the GPU."""
    page = browser.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    person = EVALUATION.parent / "composition" / "full-body.jpg"
    assert any(detect(page, person)["faces"] for _ in range(40)), "No faces"
    assert any(detect(page, EVALUATION / "flower-01.jpg", outline={"clear": True}).get("outline") for _ in range(40)), "No outline"
    if name == "chromium":
        assert page.evaluate(IMPROVE, "clean") == "done"
    page.close()


def main():
    name = parse_arguments(__doc__, default_browser="chromium").browser
    with TemporaryDirectory() as folder:
        app, uploaded = Path(folder, "app"), Path(folder, "models")
        shutil.copytree(ROOT / "prototype", app / "prototype")
        shutil.copy(ROOT / "firebase.json", app)
        model_host.collect(app, uploaded)
        check_uploaded_files(uploaded)

        broken = {"now": False}
        models_server, from_host = serve(uploaded, read_headers_file(uploaded / "_headers"), broken)
        address = f"http://127.0.0.1:{models_server.server_port}"
        model_host.configure(app, address)
        rules = json.loads((app / "firebase.json").read_text(encoding="utf-8"))["hosting"]["headers"]
        app_server, from_app = serve(app / "prototype", rules)
        url = f"http://127.0.0.1:{app_server.server_port}/"

        extra = SOFTWARE_GPU if name == "chromium" else ()
        with open_browser(name, extra=extra) as browser:
            use_models(browser, name, url)
        large = set(model_host.large_files(ROOT))
        used = set(from_host)
        assert used <= large and len(used) >= 6, used
        assert not large & set(from_app), large & set(from_app)

        broken["now"] = True
        from_app.clear()
        # A new browser, so that nothing is left in the cache.
        with open_browser(name, extra=extra) as browser:
            use_models(browser, name, url)
        assert used <= set(from_app), used - set(from_app)
        for server in (app_server, models_server):
            server.shutdown()


if __name__ == "__main__":
    main()
    print("Passed: models load from the other host, and from the app's own site when that host fails.")
