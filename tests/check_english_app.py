"""Check that every screen reached in the English app is free of Japanese text."""
import json
from pathlib import Path
import re
from zipfile import ZipFile

from playwright.sync_api import expect

from browser_support import FIXTURES, GPS_PHOTO, PHONE, open_browser, parse_arguments, record_errors


SITE = Path(__file__).resolve().parents[1] / "prototype"
JAPANESE = re.compile("[\u3001-\u30ff\u4e00-\u9fff\uff01-\uff60]")
PLACEHOLDER = re.compile(r"\{\w+\}")
# Links that name their own language keep their text.
PAGE_TEXT = """() => {
    const texts = [document.title];
    const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
        const {data, parentElement} = nodes.currentNode;
        if (!parentElement.closest("body [lang]")) texts.push(data.trim());
    }
    for (const name of ["alt", "aria-label", "placeholder", "data-label"]) {
        for (const element of document.body.querySelectorAll(`[${name}]`)) texts.push(element.getAttribute(name));
    }
    return texts;
}"""


# Saved pictures contain text too, so record what the page draws.
DRAWN_TEXT = """
    window.drawnTexts = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
        window.drawnTexts.push(text);
        return fillText.call(this, text, ...rest);
    };
"""


def japanese_text(page):
    return {text for text in page.evaluate(PAGE_TEXT) if JAPANESE.search(text)}


def check_messages(browser, url):
    """Compare the Japanese text in the page and scripts with the English messages."""
    context = browser.new_context(java_script_enabled=False)
    page = context.new_page()
    page.goto(url)
    used = japanese_text(page)
    context.close()
    string = r'"(?:[^"\\]|\\.)*"'
    for script in SITE.glob("*.js"):
        used.update(json.loads(key) for key in re.findall(rf"\bt\(\s*({string})", script.read_text(encoding="utf-8")))
    for script in SITE.glob("*.js"):
        # Suggestions keep both languages side by side.
        for _, text in re.findall(rf"\bbilingual\(\s*({string}),\s*({string})\s*\)", script.read_text(encoding="utf-8")):
            assert not JAPANESE.search(json.loads(text)), text
    messages = (SITE / "messages-en.js").read_text(encoding="utf-8")
    english = {json.loads(key): json.loads(text)
               for key, text in re.findall(rf"^    ({string}): ({string}),$", messages, re.MULTILINE)}
    assert used == english.keys(), {"missing": used - english.keys(), "unused": english.keys() - used}
    for japanese, text in english.items():
        assert not JAPANESE.search(text), text
        assert sorted(PLACEHOLDER.findall(japanese)) == sorted(PLACEHOLDER.findall(text)), (japanese, text)


def check_screens(browser, url, options):
    context = browser.new_context(**options)
    page = context.new_page()
    page.add_init_script(DRAWN_TEXT)
    errors = record_errors(page)

    def check(screen):
        remaining = japanese_text(page)
        remaining.update(text for text in page.evaluate("window.drawnTexts") if JAPANESE.search(text))
        assert not remaining, (screen, remaining)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{screen} is wider than the page"

    def tool(name):
        page.locator("#tool-tabs").get_by_role("button", name=name, exact=True).click()

    def click(name):
        page.get_by_role("button", name=name, exact=True).click()

    page.goto(url + "?lang=en")
    expect(page.locator("html")).to_have_attribute("lang", "en")
    expect(page.locator("#start-title")).to_have_text("Shoot with live tips")
    expect(page.locator(".splash-promise")).to_have_text("Your photos and videoare never sent to a server")
    check("splash")
    page.keyboard.press("Escape")
    expect(page.locator("#splash")).to_have_count(0)
    assert page.title() == "AI Photo Coach – Camera and photo editor"
    check("start")

    with ZipFile(FIXTURES) as archive:
        photos = [{"name": name, "mimeType": "image/jpeg", "buffer": archive.read(name)}
                  for name in (GPS_PHOTO, "01-crop-movable.jpg", GPS_PHOTO)]
    page.locator("#photo-input").set_input_files(photos[0])
    expect(page.get_by_role("button", name="Save JPEG", exact=True)).to_be_enabled()
    for name in ("Photo", "Format", "Position", "Enhance", "Face", "Background", "Quality", "Level", "Tips", "Compare"):
        tool(name)
        check(name)
    tool("Tips")
    click("Check this photo")
    expect(page.locator("#check-photo")).to_be_hidden()
    expect(page.locator("#advice-status")).not_to_have_text("Taking a closer look at the photo.", timeout=50000)
    check("tips")
    tool("Compare")
    click("Mark an area to keep")
    check("area")
    click("Close the original photo")
    click("Set as first photo")
    page.locator("#photo-input").set_input_files(photos[1])
    expect(page.locator("#compare-after")).to_be_visible()
    click("Compare outlines")
    expect(page.locator("#contour-note")).to_contain_text("White lines")
    page.locator("#comparison-card summary").click()
    page.get_by_label("What you tried (optional)").fill("Moved closer to the window")
    expect(page.locator("#card-status")).to_have_text("For posts · 4:5")
    assert "What I tried" in page.evaluate("window.drawnTexts")
    check("comparison")

    tool("Format")
    formats = page.locator("#output-modes")
    formats.get_by_text("Story", exact=True).click()
    check("story")
    formats.get_by_text("Regular photo", exact=True).click()
    check("regular photo")
    formats.get_by_text("Instagram", exact=True).click()
    formats.get_by_text("Post", exact=True).click()
    formats.get_by_text("Carousel", exact=True).click()
    page.locator("#photo-input").set_input_files(photos[:2])
    tool("Photo")
    expect(page.locator("#carousel-list li").first).to_contain_text("Photo 1 · Cover")
    page.locator("#carousel-design summary").click()
    click("Use this photo as the reference")
    click("Make a collage")
    expect(page.locator("#status")).to_contain_text("Your collage is ready")
    check("carousel")
    tool("Format")
    formats.get_by_text("Single photo", exact=True).click()

    page.goto(url + "?lang=en#camera")
    page.reload()
    check("camera setup")
    click("Settings")
    page.get_by_role("switch", name=re.compile("^Level")).check()
    page.get_by_role("switch", name=re.compile("^Light")).check()
    page.get_by_role("switch", name="Self-timer").check()
    page.get_by_role("switch", name="Brightness control").check()
    page.get_by_role("switch", name="Night mode").check()
    page.get_by_role("switch", name="Auto detection").uncheck()
    check("camera settings")
    click("Done")
    click("Start camera")
    expect(page.locator("#shutter")).to_be_enabled()
    for subject in ("Person", "Food", "Object", "Plush", "Scenery", "Auto"):
        page.evaluate("showCameraControls()")
        page.locator("#subject-mode").get_by_text(subject, exact=True).click()
        check(f"camera {subject}")
    page.evaluate("showCameraControls()")
    page.locator("#exposure-open").click()
    page.locator("#exposure").fill("1")
    page.locator("#timer").click()
    check("timer")
    page.evaluate("showCameraControls()")
    for _ in range(2):
        page.locator("#timer").click()
    click("Take photo")
    expect(page.get_by_role("dialog", name="Your photo")).to_be_visible()
    check("photo review")

    page.goto(url + "?lang=en")
    page.reload()
    click("Photo habits")
    check("practice")
    page.locator("#practice-input").set_input_files(photos)
    expect(page.locator("#practice-count")).to_contain_text("Analyzed: 3")
    check("practice results")
    click("Memory Receipt")
    check("receipt")
    page.locator("#receipt-input").set_input_files(photos[:2])
    expect(page.locator("#receipt-save")).to_be_enabled()
    check("receipt preview")

    page.get_by_role("link", name="日本語", exact=True).click()
    expect(page.locator("html")).to_have_attribute("lang", "ja")
    expect(page.locator("#start-title")).to_have_text("構図を見ながら撮る")
    page.get_by_role("link", name="English", exact=True).click()
    expect(page.locator("#start-title")).to_have_text("Shoot with live tips")
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    arguments = parse_arguments(__doc__)
    with open_browser(fake_camera=True) as browser:
        check_messages(browser, arguments.url)
        for width in (320, 390):
            check_screens(browser, arguments.url, {**PHONE, "viewport": {"width": width, "height": 844}})
        check_screens(browser, arguments.url, {"viewport": {"width": 1280, "height": 900}})
    print("Passed: English messages and screens at 320px, 390px and 1280px in Chromium.")
