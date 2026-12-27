"""Check that each suggestion opens the section of the guide that shows how to follow it, and that the camera comes back."""
import re

from playwright.sync_api import expect

from browser_support import (
    PHONE, canvas_camera, open_browser, open_camera, parse_arguments, record_errors, set_camera_option,
)


GUIDES = {"ja": "/guides/advice-ja.html", "en": "/guides/advice-en.html"}
SHOW_PAGE = """(hidden) => {
    Object.defineProperty(document, "hidden", {configurable: true, get: () => hidden});
    document.dispatchEvent(new Event("visibilitychange"));
}"""
# Even light, so nothing but the tilt needs a suggestion.
ROOM = canvas_camera(1200, 900, """
    drawing.fillStyle = "#8b8f8c";
    drawing.fillRect(0, 0, 1200, 900);
""")


def check_sections(browser, origin):
    """Everything the camera or the photo check can say has a section, in both languages."""
    page = browser.new_page()
    assert page.goto(origin + "/").ok
    topics = page.evaluate("""() => {
        const presets = Object.values(compositionPresets).flatMap((choices) => Object.values(choices));
        const named = {...suggestions, ...Object.fromEntries(presets.map((preset) => [preset.guide, preset]))};
        // These ask for a retake, at least for some photos.
        for (const name of ["shake", "focus", "stray"]) named[`photo ${name}`] = photoSuggestions[name];
        return {...Object.fromEntries(Object.entries(named).map(([name, {help}]) => [name, help ?? null])),
            ...Object.fromEntries(Object.keys(subjectGuides).map((kind) => [`kind ${kind}`, kind]))};
    }""")
    sections = {}
    for language, path in GUIDES.items():
        for width in (320, 390, 1280):
            page.set_viewport_size({"width": width, "height": 844})
            assert page.goto(origin + path, wait_until="networkidle").ok
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (path, width)
            # The app's own styles are loaded too, and must not reach into a section.
            spilled = page.locator(".advice-topic").evaluate_all(
                "topics => topics.filter((topic) => topic.scrollHeight > topic.clientHeight).map(({id}) => id)")
            assert not spilled, (path, width, spilled)
        expect(page.locator("html")).to_have_attribute("lang", language)
        sections[language] = page.locator(".advice-topic").evaluate_all("topics => topics.map(({id}) => id)")
        missing = {name: topic for name, topic in topics.items() if f"tip-{topic}" not in sections[language]}
        assert not missing, (language, missing)
        listed = page.locator(".advice-index a").evaluate_all("links => links.map((link) => link.getAttribute('href').slice(1))")
        assert listed == sections[language], (listed, sections[language])
        for picture in page.locator(".advice-pictures img").all():
            picture.scroll_into_view_if_needed()
            expect(picture).to_have_js_property("complete", True)
            assert picture.evaluate("image => image.naturalWidth"), picture.get_attribute("src")
    assert sections["ja"] == sections["en"]
    page.close()


def check_camera(browser, origin, language, options):
    context = browser.new_context(**options)
    page = context.new_page()
    errors = record_errors(page)
    page.add_init_script(ROOM)
    page.goto(origin + "/")
    open_camera(page)
    set_camera_option(page, "自動検出", False)
    set_camera_option(page, "水準器", True)
    if language == "en":
        page.goto(origin + "/?lang=en#camera")
        page.reload()
    start = page.locator("#camera-start")
    stop = page.locator("#camera-stop")
    advice = page.locator("#camera-advice")
    link = page.locator("#camera-help")
    expect(link).to_be_hidden()
    start.click()
    expect(advice).to_contain_text("when you're ready" if language == "en" else "シャッターを押せます")
    expect(link).to_be_hidden()

    fullscreen = page.locator("#camera-view.camera-live").count() > 0
    tilt = """(gamma) => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", {beta: 80, gamma}))"""
    page.evaluate(tilt, 30)
    expect(advice).to_contain_text("Slightly tilted" if language == "en" else "少し傾いています")
    if fullscreen:
        page.evaluate("showCameraControls()")
        expect(link).to_be_hidden()
        page.evaluate("hideCameraControls()")
        # The subject choices fade out in the same place.
        expect(page.locator("#subject-mode")).to_have_css("visibility", "hidden")
    expect(link).to_be_visible()
    assert link.get_attribute("aria-label") == ("See how" if language == "en" else "やり方を見る")

    # The start of the line works as well as the mark at its end.
    with context.expect_page() as opened:
        box = advice.bounding_box()
        page.mouse.click(box["x"] + 20, box["y"] + box["height"] / 2)
    guide = opened.value
    guide.wait_for_load_state("networkidle")
    assert guide.url == origin + GUIDES[language] + "#tip-level", guide.url
    section = guide.locator("#tip-level")
    expect(section).to_be_in_viewport()
    # The strip that stays at the top must not cover the heading.
    strip = guide.locator(".advice-return").bounding_box()
    assert section.locator("h2").bounding_box()["y"] >= strip["y"] + strip["height"]
    assert guide.evaluate("window.opener") is None

    # The browser hides the camera's tab while the guide is open. The camera is off meanwhile.
    page.evaluate(SHOW_PAGE, True)
    expect(stop).to_be_hidden()
    assert page.evaluate("cameraStream") is None
    guide.close()
    page.evaluate(SHOW_PAGE, False)
    expect(stop).to_be_visible()
    expect(page.locator("#shutter")).to_be_enabled()

    # Leaving for any other reason keeps the camera off until the person starts it.
    page.evaluate("helpOpenedAt = -Infinity")
    page.evaluate(SHOW_PAGE, True)
    page.evaluate(SHOW_PAGE, False)
    page.wait_for_timeout(300)
    expect(start).to_be_visible()
    expect(link).to_be_hidden()

    # The photo's note links to the same section, unless the photo itself can be fixed.
    start.click()
    expect(page.locator("#shutter")).to_be_enabled()
    page.evaluate("showCue({cue: 'closer', fixed: false}, 'ready', {})")
    assert link.get_attribute("href").endswith("#tip-size")
    page.evaluate("photoCheck.pause = () => {}; photoCheck.check = () => {}; clearInterval(lightTimer)")
    page.locator("#shutter").click()
    shot = page.locator("#shot-help")
    expect(shot).to_be_visible()
    assert shot.get_attribute("href") == GUIDES[language] + "#tip-size"
    expect(shot).to_have_text("See how" if language == "en" else "やり方を見る")
    assert shot.bounding_box()["height"] >= 44
    page.evaluate("""() => {
        const list = document.createElement("div");
        photoAdvice.listFindings(list, [
            {text: "retake", fix: null, help: "focus"}, {text: "fix", fix: {label: "fix it"}, help: "level"},
        ]);
        window.findingLinks = [...list.querySelectorAll("a")].map((item) => item.getAttribute("href"));
    }""")
    assert page.evaluate("window.findingLinks") == [GUIDES[language] + "#tip-focus"]
    assert not errors, errors
    context.close()


def check_line(browser, origin):
    """The mark at the end never pushes a line that fits a phone screen onto a second one."""
    for query in ("", "?lang=en"):
        context = browser.new_context(**PHONE)
        page = context.new_page()
        page.add_init_script(ROOM)
        page.goto(f"{origin}/{query}#camera")
        page.locator("#camera-start").click()
        expect(page.locator("#shutter")).to_be_enabled()
        wrapped = page.evaluate("""() => {
            clearInterval(lightTimer);
            hideCameraControls();
            const presets = Object.values(compositionPresets).flatMap((choices) => Object.values(choices));
            const lines = [...Object.values(suggestions).map(({live}) => live), ...presets.map(({guide}) => guide),
                ...Object.values(subjectGuides)];
            return lines.filter((line) => {
                const [plain, marked] = ["", "eyes"].map((topic) => {
                    setGuidance(line, "tip", topic);
                    return advice.getBoundingClientRect().height;
                });
                return marked > plain;
            });
        }""")
        assert not wrapped, wrapped
        context.close()


if __name__ == "__main__":
    origin = re.sub("/$", "", parse_arguments(__doc__).url)
    with open_browser() as browser:
        check_sections(browser, origin)
        check_line(browser, origin)
        for language in GUIDES:
            for options in (PHONE, {"viewport": {"width": 1280, "height": 900}}):
                check_camera(browser, origin, language, options)
    print("Passed: every suggestion opens its section in both languages, and the camera returns afterwards.")
