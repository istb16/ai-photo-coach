import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


SITE = Path(__file__).resolve().parent / "prototype"
_, *worker_config = (SITE / "_headers").read_text(encoding="utf-8").splitlines()
WORKER_HEADERS = dict(line.strip().split(": ", 1) for line in worker_config if line.startswith("  "))


class SiteHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        if urlsplit(self.path).path == "/detector-worker.js":
            for name, value in WORKER_HEADERS.items():
                self.send_header(name, value)
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description="Serve the AI Photo Coach prototype.")
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3000)
    args = parser.parse_args()
    with ThreadingHTTPServer((args.bind, args.port), partial(SiteHandler, directory=SITE)) as httpd:
        print(f"AI Photo Coach on http://{args.bind}:{args.port}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
