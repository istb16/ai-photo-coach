"""Check that the bundled fonts cover the interface and never load more for typed text."""
import re

from playwright.sync_api import expect

from browser_support import PHONE, open_browser, parse_arguments, record_requests


FONT = "/vendor/noto-sans-jp/noto-sans-jp-ui"
SPLASH_FONT = "/vendor/shippori-mincho/shippori-mincho-splash.woff2"


def covered_characters(css):
    covered = set()
    for first, last in re.findall(r"U\+([0-9A-F]+)(?:-([0-9A-F]+))?", css):
        covered |= set(range(int(first, 16), int(last or first, 16) + 1))
    return covered


def check_page(browser, origin, path, fonts):
    page = browser.new_page(**PHONE)
    requests = record_requests(page)
    assert page.goto(origin + path, wait_until="networkidle").ok
    assert sorted(url for url in requests if ".woff" in url) == sorted(origin + font for font in fonts), requests
    loaded = page.evaluate("[...document.fonts].filter((font) => font.status === 'loaded').length")
    assert loaded == len(fonts), loaded

    covered = covered_characters(page.request.get(origin + FONT + ".css").text())
    sources = page.locator("script[src]").evaluate_all("scripts => scripts.map((script) => script.src)")
    text = page.locator("html").inner_html() + "".join(page.request.get(url).text() for url in sources)
    # Every Japanese character shown by the interface uses one font, so sentences never mix two.
    missing = sorted({character for character in text if "\u3000" < character < "\ufaff" and ord(character) not in covered})
    assert not missing, f"Run scripts/build_ui_font.py to add {''.join(missing)} ({path})"
    return page, requests


def check_splash_font(browser, origin, path):
    """The splash font holds only the characters of its title and promise, so new wording needs a rebuild."""
    page = browser.new_page(**PHONE)
    assert page.goto(origin + path, wait_until="networkidle").ok
    # A missing character is drawn exactly like the fallback font.
    missing = page.evaluate("""async () => {
      const text = [...document.querySelectorAll(".splash-name, .splash-promise")].map((line) => line.textContent).join("");
      await document.fonts.load("600 100px 'Splash Mincho'", text);
      const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      context.canvas.width = context.canvas.height = 120;
      const draw = (character, font) => {
        context.clearRect(0, 0, 120, 120);
        context.font = `600 100px ${font}`;
        context.fillText(character, 5, 100);
        return context.canvas.toDataURL();
      };
      return [...new Set(text)].filter((character) =>
        character.trim() && draw(character, '"Splash Mincho", sans-serif') === draw(character, "sans-serif"));
    }""")
    assert not missing, f"Run scripts/build_ui_font.py to add {''.join(missing)} to the splash font"
    page.close()


def check_ui_font(browser, origin):
    page, requests = check_page(browser, origin, "/", (FONT + ".woff2", SPLASH_FONT))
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
    for path in ("/guides/ja.html", "/guides/en.html", "/guides/advice-ja.html", "/guides/advice-en.html"):
        check_page(browser, origin, path, (FONT + ".woff2",))[0].close()


if __name__ == "__main__":
    origin = parse_arguments(__doc__).url.rstrip("/")
    with open_browser() as browser:
        check_ui_font(browser, origin)
        for path in ("/", "/?lang=en"):
            check_splash_font(browser, origin, path)
    print("Passed: the bundled fonts cover the interface, and typed text loads nothing.")
