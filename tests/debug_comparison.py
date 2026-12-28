"""Temporary: find out which comparison picture changes on WebKit."""
import sys
from hashlib import sha1
from zipfile import ZipFile
from playwright.sync_api import expect
from browser_support import FIXTURES, PHONE, load_photo, open_browser, open_tool, select_format
from check_instagram_outputs import comparison_pixels


def look(image):
    found = comparison_pixels(image)
    return sha1(str(found).encode()).hexdigest()[:6]


def jpeg(page):
    return page.evaluate("""async () => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1",
        await prepared.arrayBuffer()))).slice(0, 3).map((byte) => byte.toString(16)).join("-")""")


name, url = sys.argv[1:3]
with open_browser(sys.argv[3] if len(sys.argv) > 3 else "webkit") as browser, ZipFile(FIXTURES) as fixtures:
    for trial in range(6):
        page = browser.new_page(**PHONE)
        page.set_default_timeout(8000)
        page.goto(url)
        load_photo(page, fixtures, "01-crop-movable.jpg")
        select_format(page, "feed")
        open_tool(page, "比べる")
        page.get_by_role("button", name="最初の一枚にする").click()
        before, after = page.locator("#compare-before"), page.locator("#compare-after")
        expect(before).to_be_visible()
        steps = [look(before)]
        load_photo(page, fixtures, "02-crop-needs-padding.jpg")
        expect(after).to_be_visible()
        steps += [look(after), look(before), jpeg(page)]
        for wait in (0, 600):
            select_format(page, "story")
            expect(page.locator("#compare-photos")).to_be_hidden()
            select_format(page, "feed")
            open_tool(page, "比べる")
            expect(after).to_be_visible()
            page.wait_for_timeout(wait)
            steps += ["|", look(before), look(after), look(before), look(after), jpeg(page)]
        print(name, trial, *steps, flush=True)
        page.close()
