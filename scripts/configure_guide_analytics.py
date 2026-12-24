"""Set the Firebase Hosting project's default URL as the guide analytics origin."""
import os
from pathlib import Path
import re

SITE = Path(__file__).resolve().parents[1] / "prototype"
PROJECT_ID = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]")
ORIGIN_SETTING = r'<meta name="guide-analytics-origin" content="(?:https://[a-z0-9-]+\.web\.app)?">'


def configure(site, project_id):
    if not PROJECT_ID.fullmatch(project_id):
        raise ValueError("The Firebase project ID is missing or does not match the expected format.")
    origin = f"https://{project_id}.web.app"
    for name in ("index.html", "guides/ja.html", "guides/en.html", "guides/metrics.html"):
        path = site / name
        html = path.read_text(encoding="utf-8")
        html, settings = re.subn(ORIGIN_SETTING, f'<meta name="guide-analytics-origin" content="{origin}">', html)
        if settings != 1:
            raise ValueError(f"Expected exactly one analytics origin setting in {name}.")
        if name in ("guides/ja.html", "guides/en.html"):
            html, sources = re.subn(r"frame-src (?:'none'|https://[a-z0-9-]+\.web\.app);", f"frame-src {origin};", html)
            if sources != 1:
                raise ValueError(f"Expected exactly one analytics frame policy in {name}.")
        path.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    configure(SITE, os.environ.get("FIREBASE_PROJECT_ID", "").strip())
