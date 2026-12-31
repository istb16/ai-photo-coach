import argparse
from functools import partial
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent
HOSTING = json.loads((ROOT / "firebase.json").read_text(encoding="utf-8"))["hosting"]
SITE = ROOT / HOSTING["public"]


class SiteHandler(SimpleHTTPRequestHandler):
    rules = HOSTING["headers"]

    def end_headers(self):
        path = urlsplit(self.path).path
        # As on Firebase Hosting, a later rule replaces an earlier value of the same header.
        headers = {}
        for rule in self.rules:
            if rule["source"] in ("**", path) or PurePosixPath(path).match(rule["source"]):
                headers.update({header["key"]: header["value"] for header in rule["headers"]})
        for key, value in headers.items():
            self.send_header(key, value)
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
