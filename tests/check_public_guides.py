"""Verify public guide discovery and first actions in Chromium."""
import argparse
import os
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from xml.etree import ElementTree

from playwright.sync_api import expect, sync_playwright


PRODUCTION = "https://aipc.tk3.biz"
GUIDE_PATHS = {"ja": "/guides/ja.html", "en": "/guides/en.html"}
LANGUAGES = {
    "ja": ("English", "カメラで試す", "撮影済みの写真を整える", ("通常の写真", "投稿", "1枚", "複数枚", "ストーリー")),
    "en": ("日本語", "Try the camera", "Edit a photo", ("Regular photo", "Feed post", "one photo", "multiple photos", "Story")),
}
ANALYTICS_ORIGIN = "https://guide-metrics.test"
ANALYTICS_SITE = Path(__file__).resolve().parents[1] / "analytics-site"
GUIDE_ASSETS = {"/favicon.png", "/styles.css", "/guides/guides.css", "/guides/analytics.js"}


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
        assert page.locator("form, input, iframe").count() == 0
        expect(page.locator("#guide-analytics")).to_be_hidden()
        scripts = page.locator("script")
        expect(scripts).to_have_count(1)
        expect(scripts).to_have_attribute("src", "/guides/analytics.js")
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



def check_analytics(context, origin):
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

    def enabled_guide(route):
        response = route.fetch()
        html = response.text().replace("frame-src 'none';", f"frame-src {ANALYTICS_ORIGIN};")
        html = html.replace('name="guide-analytics-origin" content=""',
                            f'name="guide-analytics-origin" content="{ANALYTICS_ORIGIN}"')
        route.fulfill(response=response, body=html)

    context.route(f"{origin}/guides/*.html", enabled_guide)
    context.route(f"{ANALYTICS_ORIGIN}/", lambda route: route.fulfill(
        status=200,
        content_type="text/html",
        headers={"Content-Security-Policy": f"frame-ancestors {origin}"},
        path=ANALYTICS_SITE / "index.html",
    ))
    context.route(f"{ANALYTICS_ORIGIN}/analytics.js", lambda route: route.fulfill(
        status=200, content_type="application/javascript", path=ANALYTICS_SITE / "analytics.js",
    ))
    context.route("https://www.googletagmanager.com/**", intercept)
    page = context.new_page()
    page.goto(origin + "/guides/ja.html", wait_until="networkidle")
    expect(page.locator("iframe")).to_have_count(0)
    assert not google
    page.get_by_role("button", name="計測を許可").click()
    expect(page.locator("iframe")).to_have_attribute("src", ANALYTICS_ORIGIN + "/#ja")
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
    expect(page.locator("iframe")).to_have_attribute("src", ANALYTICS_ORIGIN + "/#en")
    page.wait_for_load_state("networkidle")
    assert len(google) == 2
    page.get_by_role("button", name="Turn off analytics").click()
    expect(page.locator("iframe")).to_have_count(0)
    page.reload(wait_until="networkidle")
    expect(page.get_by_role("button", name="Allow analytics")).to_be_visible()
    assert len(google) == 2

    page.goto(ANALYTICS_ORIGIN + "/#ja", wait_until="networkidle")
    assert len(google) == 2
    page.goto(origin + "/guides/ja.html", wait_until="networkidle")
    with page.expect_request("https://www.googletagmanager.com/gtm.js?id=GTM-N58XT89Z"):
        page.get_by_role("button", name="計測を許可").click()
    page.wait_for_load_state("networkidle")
    assert len(google) == 3
    page.get_by_role("link", name="カメラで試す").click()
    expect(page.locator("#camera-start")).to_be_visible()
    page.wait_for_load_state("networkidle")
    expect(page.locator('iframe, script[src*="analytics"]')).to_have_count(0)
    assert len(google) == 3
    page.close()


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
        context = browser.new_context(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
        page = context.new_page()
        check_guide_flow(page, origin)
        check_sitemap(page, origin)
        check_analytics(page.context, origin)
        browser.close()
    print("Passed: bilingual guides, static requests, search metadata, analytics consent and manual camera/editor entry in Chromium.")
