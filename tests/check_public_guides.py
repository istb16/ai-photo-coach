"""Verify public guide discovery and first actions in Chromium."""
import argparse
import json
from mimetypes import guess_type
from pathlib import Path
from runpy import run_path
from shutil import copyfile
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit
from xml.etree import ElementTree

from playwright.sync_api import expect

from browser_support import open_browser, record_errors


PRODUCTION = "https://aipc.tk3.biz"
GUIDE_PATHS = {"ja": "/guides/ja.html", "en": "/guides/en.html"}
ADVICE_PATHS = ("/guides/advice-ja.html", "/guides/advice-en.html")
LANGUAGES = {
    "ja": ("English", "カメラで試す", "写真を整える", ("通常の写真", "投稿", "1枚", "カルーセル", "ストーリーズ")),
    "en": ("日本語", "Try the camera", "Edit a photo", ("Regular photo", "Post", "Single photo", "Carousel", "Story")),
}
# Each guide opens the app in its own language, with these labels.
APP = {
    "ja": ("/", "カメラを開始", "撮影する", "JPEGを保存", "見本で試す"),
    "en": ("/?lang=en", "Start camera", "Take photo", "Save JPEG", "Try a sample"),
}
PROJECT_ID = "aipc-analytics-test"
ANALYTICS_ORIGIN = f"https://{PROJECT_ID}.web.app"
METRICS_PATH = "/guides/metrics.html"
ROOT = Path(__file__).resolve().parents[1]
GUIDE_ASSETS = {
    "/favicon.png", "/styles.css", "/guides/guides.css", "/guides/analytics.js", "/production-host.js",
    "/vendor/noto-sans-jp/noto-sans-jp-ui.css", "/vendor/noto-sans-jp/noto-sans-jp-ui.woff2",
}


def check_share_image(page, origin):
    image = page.locator('meta[property="og:image"]').get_attribute("content")
    assert image.startswith(PRODUCTION + "/"), image
    response = page.request.get(origin + urlsplit(image).path)
    assert response.ok and response.headers["content-type"] == "image/png"
    # A PNG stores its width and height in bytes 16-24.
    size = [int.from_bytes(response.body()[start:start + 4], "big") for start in (16, 20)]
    for name, value in zip(("width", "height"), size):
        expect(page.locator(f'meta[property="og:image:{name}"]')).to_have_attribute("content", str(value))
    assert page.locator('meta[property="og:image:alt"]').get_attribute("content")
    expect(page.locator('meta[name="twitter:card"]')).to_have_attribute("content", "summary_large_image")


def check_home_metadata(page, origin):
    assert page.goto(origin + "/", wait_until="networkidle").ok
    expect(page.locator('link[rel="canonical"]')).to_have_attribute("href", PRODUCTION + "/")
    expect(page.locator('meta[property="og:url"]')).to_have_attribute("content", PRODUCTION + "/")
    assert page.locator('meta[name="description"]').get_attribute("content")
    check_share_image(page, origin)


def check_metadata(page, language):
    expect(page.locator("html")).to_have_attribute("lang", language)
    canonical = PRODUCTION + GUIDE_PATHS[language]
    expect(page.locator('link[rel="canonical"]')).to_have_attribute("href", canonical)
    expect(page.locator('meta[property="og:url"]')).to_have_attribute("content", canonical)
    assert page.locator('meta[name="description"]').get_attribute("content")
    for alternate, path in GUIDE_PATHS.items():
        expect(page.locator(f'link[rel="alternate"][hreflang="{alternate}"]')).to_have_attribute("href", PRODUCTION + path)
    expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).to_have_attribute("href", PRODUCTION + GUIDE_PATHS["en"])


def check_guide_flow(page, origin):
    requests = []
    page.on("request", lambda request: requests.append(request))
    errors = record_errors(page)
    page.add_init_script("""
      window.cameraRequests = 0;
      const getCamera = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (options) => {
        window.cameraRequests++;
        return getCamera(options);
      };
    """)

    assert page.goto(origin + "/", wait_until="networkidle").ok
    # Close the splash first, so only requests made on the way to the guides are recorded.
    page.keyboard.press("Escape")
    expect(page.locator("#splash")).to_have_count(0)
    page.wait_for_load_state("networkidle")
    requests.clear()
    page.get_by_role("link", name="スマホ撮影ガイド").click()
    for language, alternate in (("ja", "en"), ("en", "ja")):
        switch, camera, editor, formats = LANGUAGES[language]
        app = APP[language][0]
        assert page.url == origin + GUIDE_PATHS[language]
        check_metadata(page, language)
        expect(page.locator(".guide-scene")).to_have_count(3)
        assert page.locator("form, input, iframe").count() == 0
        expect(page.locator("#guide-analytics")).to_be_hidden()
        assert page.locator("script").evaluate_all("scripts => scripts.map(script => script.getAttribute('src'))") == [
            "/production-host.js", "/guides/analytics.js",
        ]
        assert page.evaluate("document.documentElement.scrollWidth === window.innerWidth")
        for label in formats:
            expect(page.locator("dl")).to_contain_text(label)
        entry = page.locator("#guide-entry")
        expect(entry.get_by_role("link", name=camera, exact=True)).to_have_attribute("href", app + "#camera")
        expect(entry.get_by_role("link", name=editor, exact=True)).to_have_attribute("href", app)
        expect(page.locator(f'.guide-output a[href="{app}#camera"]')).to_be_visible()
        expect(page.locator(f'.guide-output a[href="{app}"]')).to_be_visible()
        page.get_by_role("link", name=switch, exact=True).click()
        assert page.url == origin + GUIDE_PATHS[alternate]

    assert requests
    for request in requests:
        url = urlsplit(request.url)
        assert url.netloc == urlsplit(origin).netloc and not url.query, request.url
        assert url.path in GUIDE_ASSETS.union(GUIDE_PATHS.values()), (request.url, request.frame.url)
        assert request.method == "GET" and not request.post_data, request.url

    for language, path in GUIDE_PATHS.items():
        _, camera, editor, _ = LANGUAGES[language]
        app, start, shutter, save, sample = APP[language]
        assert page.goto(origin + path, wait_until="networkidle").ok
        camera_link, _ = first_screen_links(page, camera, editor)
        camera_link.click()
        assert page.url == origin + app + "#camera"
        expect(page.locator("#camera-title")).to_be_focused()
        expect(page.locator("#camera-start")).to_be_visible()
        expect(page.locator("#shutter")).to_be_hidden()
        assert page.evaluate("window.cameraRequests") == 0
        page.locator("#camera-settings-open").click()
        page.locator("#detection-enabled").uncheck()
        page.locator("#camera-settings [type=submit]").click()
        expect(page.locator("#camera-start")).to_have_text(start)
        page.locator("#camera-start").click()
        expect(page.locator("#shutter")).to_be_enabled()
        assert page.evaluate("window.cameraRequests") == 1
        page.locator("#shutter").click()
        expect(page.locator("#preview")).to_be_visible()
        expect(page.locator("#shutter")).to_have_text(shutter)
        expect(page.locator("#save")).to_have_accessible_name(save)

        assert page.goto(origin + path, wait_until="networkidle").ok
        _, editor_link = first_screen_links(page, camera, editor)
        editor_link.click()
        assert page.url == origin + app
        expect(page.locator("#start-title")).to_be_visible()
        page.get_by_role("button", name=sample).click()
        expect(page.locator("#preview")).to_be_visible()
        assert page.evaluate("window.cameraRequests") == 0
    assert not errors, errors


def first_screen_links(page, camera, editor):
    assert page.evaluate("window.scrollY === 0 && document.documentElement.scrollWidth === innerWidth")
    entry = page.locator("#guide-entry")
    links = [entry.get_by_role("link", name=label, exact=True) for label in (camera, editor)]
    for link in links:
        box = link.bounding_box()
        assert box and box["height"] >= 44 and box["y"] >= 0, (page.url, box)
        assert box["y"] + box["height"] <= page.viewport_size["height"], (page.url, box)
    return links


def check_analytics(context, release):
    google = []
    gtm_fixture = """
        let isolated = false;
        try { parent.document.title; } catch (error) { isolated = error.name === "SecurityError"; }
        window.analyticsFixture = {
          isolated,
          origin: self.origin,
          referrer: document.referrer,
          layer: dataLayer.map(entry => entry.event ? entry.event : Array.from(entry)),
        };
    """

    def intercept(route):
        request = route.request
        google.append(request)
        route.fulfill(status=200, content_type="application/javascript", body=gtm_fixture)

    hosting = json.loads((ROOT / "firebase.json").read_text(encoding="utf-8"))["hosting"]

    def firebase_site(route):
        path = urlsplit(route.request.url).path
        relative = path.lstrip("/") or "index.html"
        file = release / relative
        if not file.is_file():
            file = ROOT / "prototype" / relative
        headers = {
            header["key"]: header["value"]
            for rule in hosting["headers"] if rule["source"] in ("**", path)
            for header in rule["headers"]
        }
        route.fulfill(status=200, content_type=guess_type(file.name)[0], headers=headers, path=file)

    alternate = f"https://{PROJECT_ID}.firebaseapp.com"
    for host in (PRODUCTION, ANALYTICS_ORIGIN, alternate):
        context.route(f"{host}/**", firebase_site)
    context.route("https://www.googletagmanager.com/**", intercept)
    page = context.new_page()
    page.goto(PRODUCTION + "/guides/ja.html", wait_until="networkidle")
    expect(page.locator("iframe")).to_have_count(0)
    assert not google
    page.get_by_role("button", name="計測を許可").click()
    expect(page.locator("iframe")).to_have_attribute("src", ANALYTICS_ORIGIN + METRICS_PATH + "#ja")
    frame = page.locator("iframe").element_handle().content_frame()
    frame.wait_for_function("window.analyticsFixture?.isolated === true")
    proof = frame.evaluate("window.analyticsFixture")
    assert proof["origin"] == ANALYTICS_ORIGIN and proof["referrer"] == ""
    assert proof["layer"][0][2] == {
        "analytics_storage": "denied",
        "ad_storage": "denied",
        "ad_user_data": "denied",
        "ad_personalization": "denied",
    }
    fields = proof["layer"][1][1]
    assert fields["page_location"] == PRODUCTION + GUIDE_PATHS["ja"]
    assert fields["page_referrer"] == "" and fields["language"] == "ja"
    assert len(google) == 1 and google[0].method == "GET"
    tag_url = urlsplit(google[0].url)
    assert tag_url.path == "/gtm.js" and parse_qs(tag_url.query) == {"id": ["GTM-N58XT89Z"]}
    assert "referer" not in google[0].all_headers()

    page.get_by_role("link", name="English", exact=True).click()
    expect(page.get_by_role("button", name="Turn off analytics")).to_be_visible()
    expect(page.locator("iframe")).to_have_attribute("src", ANALYTICS_ORIGIN + METRICS_PATH + "#en")
    page.wait_for_load_state("networkidle")
    assert len(google) == 2
    page.get_by_role("button", name="Turn off analytics").click()
    expect(page.locator("iframe")).to_have_count(0)
    page.reload(wait_until="networkidle")
    expect(page.get_by_role("button", name="Allow analytics")).to_be_visible()
    assert len(google) == 2

    page.goto(ANALYTICS_ORIGIN + METRICS_PATH + "#ja", wait_until="networkidle")
    assert len(google) == 2
    page.goto(PRODUCTION + "/guides/ja.html", wait_until="networkidle")
    with page.expect_request("https://www.googletagmanager.com/gtm.js?id=GTM-N58XT89Z"):
        page.get_by_role("button", name="計測を許可").click()
    page.wait_for_load_state("networkidle")
    assert len(google) == 3
    page.locator("#guide-entry").get_by_role("link", name="カメラで試す").click()
    expect(page.locator("#camera-start")).to_be_visible()
    page.wait_for_load_state("networkidle")
    expect(page.locator('iframe, script[src*="analytics"]')).to_have_count(0)
    assert len(google) == 3

    page.goto(ANALYTICS_ORIGIN + "/index.html#camera", wait_until="networkidle")
    page.wait_for_url(PRODUCTION + "/index.html#camera")
    expect(page.locator("#camera-start")).to_be_visible()
    page.goto(alternate + GUIDE_PATHS["en"], wait_until="networkidle")
    page.wait_for_url(PRODUCTION + GUIDE_PATHS["en"])
    expect(page.get_by_role("button", name="Turn off analytics")).to_be_visible()
    page.wait_for_load_state("networkidle")
    assert len(google) == 4
    page.close()


def staged_release(release):
    release.mkdir(exist_ok=True)
    (release / "guides").mkdir()
    for name in ("index.html", "guides/metrics.html", *(path.lstrip("/") for path in GUIDE_PATHS.values())):
        copyfile(ROOT / "prototype" / name, release / name)
    configure = run_path(str(ROOT / "scripts/configure_guide_analytics.py"))["configure"]
    configure(release, PROJECT_ID)
    return release


def check_sitemap(page, origin):
    robots = page.request.get(origin + "/robots.txt")
    assert robots.ok and f"Sitemap: {PRODUCTION}/sitemap.xml" in robots.text()
    sitemap = page.request.get(origin + "/sitemap.xml")
    assert sitemap.ok
    namespace = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
    locations = {element.text for element in ElementTree.fromstring(sitemap.body()).iter(namespace + "loc")}
    assert locations == {PRODUCTION + path for path in ("/", *GUIDE_PATHS.values(), *ADVICE_PATHS)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", nargs="?", default="http://127.0.0.1:3000")
    origin = parser.parse_args().origin.rstrip("/")
    with open_browser(fake_camera=True) as browser:
        for width, height in ((320, 568), (390, 844)):
            context = browser.new_context(viewport={"width": width, "height": height}, is_mobile=True, has_touch=True)
            page = context.new_page()
            check_guide_flow(page, origin)
            context.close()
        context = browser.new_context()
        page = context.new_page()
        check_sitemap(page, origin)
        check_home_metadata(page, origin)
        for path in GUIDE_PATHS.values():
            assert page.goto(origin + path, wait_until="networkidle").ok
            check_share_image(page, origin)
        with TemporaryDirectory() as directory:
            check_analytics(context, staged_release(Path(directory)))
    print("Passed: bilingual guides, static requests, first-screen actions at 320px and 390px, manual capture, editing and analytics consent in Chromium.")
