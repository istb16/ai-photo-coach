"""Check that the bundled font covers the interface and never loads more for typed text."""
import re

from playwright.sync_api import expect

from browser_support import PHONE, open_browser, parse_arguments, record_requests


FONT = "/vendor/noto-sans-jp/noto-sans-jp-ui"


def covered_characters(css):
    covered = set()
    for first, last in re.findall(r"U\+([0-9A-F]+)(?:-([0-9A-F]+))?", css):
        covered |= set(range(int(first, 16), int(last or first, 16) + 1))
    return covered


def check_page(browser, origin, path):
    page = browser.new_page(**PHONE)
    requests = record_requests(page)
    assert page.goto(origin + path, wait_until="networkidle").ok
    assert [url for url in requests if ".woff" in url] == [origin + FONT + ".woff2"], requests
    assert page.evaluate("[...document.fonts].map((font) => font.status)") == ["loaded"]

    covered = covered_characters(page.request.get(origin + FONT + ".css").text())
    sources = page.locator("script[src]").evaluate_all("scripts => scripts.map((script) => script.src)")
    text = page.locator("html").inner_html() + "".join(page.request.get(url).text() for url in sources)
    # Every Japanese character shown by the interface uses one font, so sentences never mix two.
    missing = sorted({character for character in text if "\u3000" < character < "\ufaff" and ord(character) not in covered})
    assert not missing, f"Run scripts/build_ui_font.py to add {''.join(missing)} ({path})"
    return page, requests


def check_ui_font(browser, origin):
    page, requests = check_page(browser, origin, "/")
    before = len(requests)
    # Loading font pieces on demand would reveal which characters someone typed.
    page.evaluate("""() => {
      const typed = document.createElement("textarea");
      typed.value = "鬱薔薇麒麟";
      typed.id = "typed-text";
      document.body.append(typed);
    }""")
    expect(page.locator("#typed-text")).to_be_visible()
    page.evaluate("document.fonts.ready")
    page.wait_for_load_state("networkidle")
    assert len(requests) == before, requests[before:]
    page.close()
    for path in ("/guides/ja.html", "/guides/en.html"):
        check_page(browser, origin, path)[0].close()


if __name__ == "__main__":
    origin = parse_arguments(__doc__).url.rstrip("/")
    with open_browser() as browser:
        check_ui_font(browser, origin)
    print("Passed: one bundled font covers the interface, and typed text loads nothing.")
