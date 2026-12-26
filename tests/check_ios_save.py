"""Check that saving an image opens the share sheet on iPhone and iPad, and downloads elsewhere."""
from pathlib import Path

from playwright.sync_api import expect

from browser_support import (
    PHONE, download, open_browser, open_camera, open_tool, parse_arguments, select_format, set_camera_option,
)


FIXTURES = Path(__file__).resolve().parent / "fixtures/composition"
PHOTO = FIXTURES / "pizza.jpg"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
FAKE_SHARE = """
    window.shares = [];
    window.shareError = null;
    window.shareAvailable = true;
    navigator.canShare = () => window.shareAvailable;
    navigator.share = async ({files}) => {
        window.shares.push(files.map(({name, type}) => `${name} ${type}`).join());
        if (window.shareError) throw new DOMException("", window.shareError);
    };
"""


def open_app(browser, url, touch_points=0, **options):
    page = browser.new_page(**options)
    page.add_init_script(FAKE_SHARE)
    page.add_init_script(f"Object.defineProperty(navigator, 'maxTouchPoints', {{ value: {touch_points} }})")
    page.saved = []
    page.on("download", lambda item: page.saved.append(item.suggested_filename))
    assert page.goto(url, wait_until="networkidle").ok
    return page


def share_from(page, label):
    """Tap a save button and return the one file it passed to the share sheet."""
    page.evaluate("window.shares = []")
    button = page.get_by_role("button", name=label, exact=True)
    expect(button).to_be_enabled()
    button.click()
    shares = page.evaluate("window.shares")
    assert len(shares) == 1 and shares[0].endswith(".jpg image/jpeg"), shares
    return shares[0]


def check_iphone(browser, url):
    page = open_app(browser, url, touch_points=5, **PHONE, user_agent=IPHONE)

    open_camera(page)
    set_camera_option(page, "自動検出", False)
    page.locator("#camera-start").click()
    expect(page.locator("#shutter")).to_be_enabled()
    page.locator("#shutter").click()
    share_from(page, "保存")
    page.get_by_role("button", name="調整する").click()
    share_from(page, "JPEGを保存")

    # Closing the sheet, or tapping again while it is open, must not download a second copy.
    for error in ("AbortError", "InvalidStateError"):
        page.evaluate("name => { window.shareError = name; }", error)
        share_from(page, "JPEGを保存")
    page.wait_for_timeout(300)
    assert not page.saved, page.saved
    expect(page.locator("#status")).not_to_contain_text("保存を開始")

    # A sheet that cannot open falls back to a download.
    page.evaluate("window.shareError = 'NotAllowedError'")
    download(page, "JPEGを保存")
    expect(page.locator("#status")).to_contain_text("保存を開始")
    page.evaluate("window.shareError = null; window.shares = []; window.shareAvailable = false")
    download(page, "JPEGを保存")
    assert page.evaluate("window.shares") == []
    page.evaluate("window.shareAvailable = true")

    select_format(page, "feed")
    open_tool(page, "比べる")
    page.locator("#comparison-card > summary").click()
    assert "post-card" in share_from(page, "カードを保存")

    select_format(page, "carousel")
    open_tool(page, "写真")
    page.locator("#photo-input").set_input_files([PHOTO, PHOTO])
    share_from(page, "この写真を保存")
    page.locator("#carousel-design > summary").click()
    page.locator("#prepare-collage").click()
    assert "collage" in share_from(page, "コラージュJPEGを保存")
    page.evaluate("window.shares = []")
    page.get_by_role("button", name="ZIPを準備", exact=True).click()
    download(page, "ZIPを保存")
    assert page.evaluate("window.shares") == [] and page.saved[-1].endswith(".zip"), page.saved

    page.evaluate("showView('receipt')")
    page.locator("#receipt-input").set_input_files(PHOTO)
    assert "receipt" in share_from(page, "レシートを保存")
    page.close()


def check_device(browser, url, shares, **options):
    page = open_app(browser, url, **options)
    page.locator("#photo-input").set_input_files(PHOTO)
    if shares:
        share_from(page, "JPEGを保存")
        assert not page.saved, page.saved
    else:
        download(page, "JPEGを保存")
        assert page.evaluate("window.shares") == []
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__)
    with open_browser(fake_camera=True) as browser:
        check_iphone(browser, args.url)
        check_device(browser, args.url, True, touch_points=5, user_agent=MAC)
        check_device(browser, args.url, False, user_agent=MAC)
        check_device(browser, args.url, False)
        check_device(browser, args.url, False, touch_points=5, **PHONE)
    print("Chromium: iPhone and iPad saves open the share sheet, with downloads for ZIP, failures and other devices.")
