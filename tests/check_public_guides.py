"""Verify public guide discovery and first actions in Chromium."""
import argparse
import os
from urllib.parse import urlsplit
from xml.etree import ElementTree

from playwright.sync_api import expect, sync_playwright


PRODUCTION = "https://aipc.tk3.biz"
GUIDE_PATHS = {"ja": "/guides/ja.html", "en": "/guides/en.html"}
LANGUAGES = {
    "ja": ("English", "カメラで試す", "撮影済みの写真を整える", ("通常の写真", "投稿", "1枚", "複数枚", "ストーリー")),
    "en": ("日本語", "Try the camera", "Edit a photo", ("Regular photo", "Feed post", "one photo", "multiple photos", "Story")),
}
GUIDE_ASSETS = {"/favicon.png", "/styles.css", "/guides/guides.css"}


def check_metadata(page, language):
    expect(page.locator("html")).to_have_attribute("lang", language)
    canonical = PRODUCTION + GUIDE_PATHS[language]
    expect(page.locator('link[rel="canonical"]')).to_have_attribute("href", canonical)
    expect(page.locator('meta[property="og:url"]')).to_have_attribute("content", canonical)
    assert page.locator('meta[name="description"]').get_attribute("content")
    for alternate, path in GUIDE_PATHS.items():
        expect(page.locator(f'link[rel="alternate"][hreflang="{alternate}"]')).to_have_attribute("href", PRODUCTION + path)


def check_guide_flow(page, origin):
    requests = []
    page.on("request", lambda request: requests.append(request))
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""
      window.cameraRequests = 0;
      const getCamera = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (options) => {
        window.cameraRequests++;
        return getCamera(options);
      };
    """)

    assert page.goto(origin + "/", wait_until="networkidle").ok
    requests.clear()
    page.get_by_role("link", name="スマホ撮影ガイド").click()
    for language, alternate in (("ja", "en"), ("en", "ja")):
        switch, camera, editor, formats = LANGUAGES[language]
        assert page.url == origin + GUIDE_PATHS[language]
        check_metadata(page, language)
        expect(page.locator(".guide-scene")).to_have_count(3)
        assert page.locator("script, form, input, iframe").count() == 0
        assert page.evaluate("document.documentElement.scrollWidth === window.innerWidth")
        for label in formats:
            expect(page.locator("dl")).to_contain_text(label)
        expect(page.get_by_role("link", name=camera)).to_have_attribute("href", "/#camera")
        expect(page.get_by_role("link", name=editor)).to_have_attribute("href", "/")
        page.get_by_role("link", name=switch, exact=True).click()
        assert page.url == origin + GUIDE_PATHS[alternate]

    assert requests
    for request in requests:
        url = urlsplit(request.url)
        assert url.netloc == urlsplit(origin).netloc and not url.query, request.url
        assert url.path in GUIDE_ASSETS.union(GUIDE_PATHS.values()), request.url
        assert request.method == "GET" and not request.post_data, request.url

    page.get_by_role("link", name="カメラで試す").click()
    assert page.url == origin + "/#camera"
    expect(page.locator("#camera-title")).to_be_focused()
    expect(page.locator("#camera-start")).to_be_visible()
    expect(page.locator("#shutter")).to_be_hidden()
    assert page.evaluate("window.cameraRequests") == 0
    page.locator("#detection-enabled").uncheck()
    page.locator("#camera-start").click()
    expect(page.locator("#shutter")).to_be_enabled()
    assert page.evaluate("window.cameraRequests") == 1
    page.locator("#shutter").click()
    expect(page.locator("#preview")).to_be_visible()

    assert page.goto(origin + GUIDE_PATHS["en"], wait_until="networkidle").ok
    page.get_by_role("link", name="Edit a photo").click()
    assert page.url == origin + "/"
    expect(page.locator("#editor-title")).to_be_visible()
    page.get_by_role("button", name="見本で試す").click()
    expect(page.locator("#preview")).to_be_visible()
    assert page.evaluate("window.cameraRequests") == 0
    assert not errors, errors


def check_sitemap(page, origin):
    robots = page.request.get(origin + "/robots.txt")
    assert robots.ok and f"Sitemap: {PRODUCTION}/sitemap.xml" in robots.text()
    sitemap = page.request.get(origin + "/sitemap.xml")
    assert sitemap.ok
    namespace = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
    locations = {element.text for element in ElementTree.fromstring(sitemap.body()).iter(namespace + "loc")}
    assert locations == {PRODUCTION + path for path in ("/", *GUIDE_PATHS.values())}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", nargs="?", default="http://127.0.0.1:3000")
    origin = parser.parse_args().origin.rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        )
        page = browser.new_page(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
        check_guide_flow(page, origin)
        check_sitemap(page, origin)
        browser.close()
    print("Passed: bilingual guides, static requests, search metadata and manual camera/editor entry in Chromium.")
