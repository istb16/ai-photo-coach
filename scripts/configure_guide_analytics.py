"""Enable the separate guide analytics origin in the staged Firebase release."""
import os
from pathlib import Path
import re

GUIDES = Path(__file__).resolve().parents[1] / "prototype" / "guides"
HTTPS_ORIGIN = re.compile(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)+")


def configure(guides, origin):
    if not origin:
        return
    if not HTTPS_ORIGIN.fullmatch(origin) or origin == "https://aipc.tk3.biz":
        raise ValueError("Set GUIDE_ANALYTICS_ORIGIN to a separate HTTPS origin without a path.")
    for language in ("ja", "en"):
        path = guides / f"{language}.html"
        page = path.read_text(encoding="utf-8")
        page, sources = re.subn(r"frame-src (?:'none'|https://[a-z0-9.-]+);", f"frame-src {origin};", page)
        page, settings = re.subn(
            r'<meta name="guide-analytics-origin" content="(?:https://[a-z0-9.-]+)?">',
            f'<meta name="guide-analytics-origin" content="{origin}">',
            page,
        )
        if sources != 1 or settings != 1:
            raise ValueError(f"Analytics settings are missing or repeated in {path.name}.")
        path.write_text(page, encoding="utf-8")


if __name__ == "__main__":
    configure(GUIDES, os.environ.get("GUIDE_ANALYTICS_ORIGIN", "").strip())
