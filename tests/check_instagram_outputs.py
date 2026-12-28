"""Verify dimensions, layout isolation and ZIP ordering for Instagram outputs."""
from io import BytesIO
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    FIXTURES, PHONE, check_jpeg, download, load_photo, open_browser, open_tool, parse_arguments, select_format,
)


def jpeg_size(source):
    with Image.open(source) as image:
        assert image.format == "JPEG"
        return image.size


def comparison_pixels(image):
    """Read a comparison picture. On a busy computer, WebKit can draw nothing just after `decode()`, so draw it again."""
    return image.evaluate("""async image => {
        await image.decode();
        const sample = document.createElement("canvas");
        sample.width = 16;
        sample.height = 16;
        const drawing = sample.getContext("2d");
        for (let attempt = 0; attempt < 50; attempt += 1) {
            drawing.drawImage(image, 0, 0, 16, 16);
            if (drawing.getImageData(8, 8, 1, 1).data[3]) {
                return { width: image.naturalWidth, height: image.naturalHeight, pixels: sample.toDataURL() };
            }
            await new Promise((resolve) => { setTimeout(resolve, 100); });
        }
        throw new Error("The comparison picture stays empty");
    }""")


def check_comparison_restart(page, fixtures):
    before = page.locator("#compare-before")
    after = page.locator("#compare-after")
    comparison = page.locator("#compare-photos")
    open_tool(page, "比べる")
    first = comparison_pixels(before)
    assert (first["width"], first["height"]) == (1080, 1440)
    load_photo(page, fixtures, "02-crop-needs-padding.jpg")
    expect(after).to_be_visible()
    second = comparison_pixels(after)
    assert (second["width"], second["height"]) == (1080, 1440)
    assert first["pixels"] != second["pixels"]
    assert comparison_pixels(before) == first

    select_format(page, "story")
    expect(comparison).to_be_hidden()
    select_format(page, "feed")
    open_tool(page, "比べる")
    expect(after).to_be_visible()
    assert comparison_pixels(before) == first and comparison_pixels(after) == second

    page.get_by_role("button", name="比較を終える").click()
    expect(comparison).to_be_hidden()
    expect(page.locator("#compare-before[src], #compare-after[src]")).to_have_count(0)
    page.get_by_role("button", name="最初の一枚にする").click()
    expect(before).to_be_visible()
    expect(after).to_be_hidden()
    assert comparison_pixels(before) == second

    load_photo(page, fixtures, "01-crop-movable.jpg")
    expect(after).to_be_visible()
    assert comparison_pixels(before) == second
    assert comparison_pixels(after)["pixels"] != second["pixels"]


def check_outputs(browser, url):
    page = browser.new_page(**PHONE)
    assert page.goto(url).ok
    formats = page.locator("#feed-formats")
    slider = page.get_by_role("slider")

    select_format(page, "original")
    expect(page.locator("#instagram-options")).to_be_hidden()
    select_format(page, "story")
    expect(page.locator("#instagram-options")).to_be_visible()
    expect(page.locator("#post-photos")).to_be_hidden()
    expect(formats).to_be_hidden()
    select_format(page, "carousel")
    expect(page.locator("#post-photos")).to_be_visible()
    expect(formats).to_be_hidden()
    select_format(page, "feed")
    expect(formats).to_be_visible()

    with ZipFile(FIXTURES) as fixtures:
        load_photo(page, fixtures, "01-crop-movable.jpg")
        open_tool(page, "位置")
        expect(slider).to_be_visible()
        slider.fill("74")
        open_tool(page, "比べる")
        page.get_by_role("button", name="最初の一枚にする").click()
        expect(page.locator("#compare-before")).to_be_visible()

        select_format(page, "feed")
        for label, size in (
            ("4:5", (1080, 1350)), ("1:1", (1080, 1080)),
            ("横長", (1080, 566)), ("3:4", (1080, 1440)),
        ):
            formats.get_by_text(label, exact=True).click()
            assert jpeg_size(download(page, "JPEGを保存")) == size
            if label != "3:4":
                expect(page.locator("#compare-photos")).to_be_hidden()
        open_tool(page, "位置")
        expect(slider).to_have_value("74")
        open_tool(page, "比べる")
        expect(page.locator("#compare-before")).to_be_visible()

        original = download(page, "JPEGを保存").read_bytes()
        select_format(page, "story")
        empty_story = download(page, "JPEGを保存").read_bytes()
        open_tool(page, "位置")
        page.get_by_label("テキスト（任意）", exact=True).fill("Story caption")
        story = download(page, "JPEGを保存").read_bytes()
        assert story != empty_story and jpeg_size(BytesIO(story)) == (1080, 1920)
        select_format(page, "feed")
        assert download(page, "JPEGを保存").read_bytes() == original

        select_format(page, "carousel")
        first = download(page, "この写真を保存").read_bytes()
        load_photo(page, fixtures, "03-orientation-6.jpg")
        expect(page.locator("#source-size")).to_have_text("1200 × 1600 px")
        second = download(page, "この写真を保存").read_bytes()
        assert first != second
        open_tool(page, "写真")
        page.get_by_role("button", name="2枚目を前へ").click()
        page.get_by_role("button", name="ZIPを準備").click()
        with ZipFile(download(page, "ZIPを保存")) as archive:
            assert archive.namelist() == ["01.jpg", "02.jpg"]
            assert archive.read("01.jpg") == second
            assert archive.read("02.jpg") == first
            assert jpeg_size(BytesIO(second)) == (1080, 1440)

        select_format(page, "feed")
        check_comparison_restart(page, fixtures)

    page.close()


def check_corner_colors(source, output_size, oriented_size):
    check_jpeg(source, output_size)
    width, height = oriented_size
    band = height // 15
    left, right = band * 0.7, width - band * 0.3
    top, bottom = band * 1.7, height - band * 1.3
    scale = min(output_size[0] / width, output_size[1] / height)
    inset_x = (output_size[0] - width * scale) / 2
    inset_y = (output_size[1] - height * scale) / 2
    # Colored markers in the upright fixture, ordered TL, TR, BL, BR.
    marks = ((left, top, (201, 65, 76)), (right, top, (52, 90, 193)),
             (left, bottom, (39, 133, 82)), (right, bottom, (167, 103, 37)))
    with Image.open(source) as image:
        for x, y, expected in marks:
            pixel = image.getpixel((round(inset_x + x * scale), round(inset_y + y * scale)))
            assert max(abs(a - b) for a, b in zip(pixel, expected)) <= 12, (x, y, pixel, expected)


def check_export_orientation(browser, url):
    page = browser.new_page(**PHONE)
    assert page.goto(url).ok
    with ZipFile(FIXTURES) as fixtures:
        for filename, source_size in (
            ("03-orientation-6.jpg", (1200, 1600)), ("04-orientation-2.jpg", (1600, 1200)),
        ):
            select_format(page, "feed")
            load_photo(page, fixtures, filename)
            expect(page.locator("#source-size")).to_have_text(f"{source_size[0]} × {source_size[1]} px")
            open_tool(page, "位置")
            page.get_by_text("写真全体を残す", exact=True).click()
            check_corner_colors(download(page, "JPEGを保存"), (1080, 1440), source_size)
            select_format(page, "story")
            check_corner_colors(download(page, "JPEGを保存"), (1080, 1920), source_size)

        select_format(page, "carousel")
        load_photo(page, fixtures, "03-orientation-6.jpg")
        expect(page.locator("#source-size")).to_have_text("1200 × 1600 px")
        open_tool(page, "写真")
        page.get_by_role("button", name="2枚目を前へ").click()
        page.get_by_role("button", name="ZIPを準備").click()
        with ZipFile(download(page, "ZIPを保存")) as archive:
            assert archive.namelist() == ["01.jpg", "02.jpg"]
            check_corner_colors(BytesIO(archive.read("01.jpg")), (1080, 1440), (1200, 1600))
            check_corner_colors(BytesIO(archive.read("02.jpg")), (1080, 1440), (1600, 1200))

    page.close()


def check_image_input_recovery(browser, url):
    page = browser.new_page(**PHONE)
    assert page.goto(url).ok
    status = page.locator("#status")
    preview = page.locator("#preview")
    save = page.get_by_role("button", name="JPEGを保存", exact=True)

    with ZipFile(FIXTURES) as fixtures:
        load_photo(page, fixtures, "05-large-8064x6048.jpg")
        expect(page.locator("#source-size")).to_have_text("8064 × 6048 px")
        check_jpeg(download(page, "JPEGを保存"), (1080, 1440))

        load_photo(page, fixtures, "08-truncated.jpg")
        expect(status).to_contain_text("写真を読み込めませんでした")
        expect(preview).to_be_hidden()
        expect(save).to_be_disabled()

        load_photo(page, fixtures, "07-transparent.png", mime_type="image/png")
        expect(page.locator("#source-size")).to_have_text("720 × 960 px")
        preview_color = preview.evaluate("canvas => [...canvas.getContext('2d').getImageData(20, 20, 1, 1).data]")
        assert preview_color == [244, 239, 229, 255], preview_color
        png_export = download(page, "JPEGを保存")
        check_jpeg(png_export, (1080, 1440))
        with Image.open(png_export) as image:
            for point, expected in (((20, 20), preview_color[:3]), ((320, 400), (20, 78, 89))):
                pixel = image.getpixel(point)
                assert max(abs(a - b) for a, b in zip(pixel, expected)) <= 5, (point, pixel)

        select_format(page, "carousel")
        load_photo(page, fixtures, "03-orientation-6.jpg")
        expect(page.locator("#carousel-count")).to_contain_text("2 / 4枚")
        open_tool(page, "写真")
        prepare = page.get_by_role("button", name="ZIPを準備", exact=True)
        bundle = page.get_by_role("button", name="ZIPを保存", exact=True)
        prepare.click()
        with ZipFile(download(page, "ZIPを保存")) as archive:
            original = [archive.read(name) for name in ("01.jpg", "02.jpg")]

        load_photo(page, fixtures, "08-truncated.jpg")
        expect(status).to_contain_text("写真を読み込めませんでした")
        expect(bundle).to_have_count(0)
        prepare.click()
        expect(status).to_contain_text("3枚目から先を準備できませんでした")
        expect(bundle).to_have_count(0)

        page.get_by_role("button", name="3枚目を削除", exact=True).click()
        expect(page.locator("#carousel-count")).to_contain_text("2 / 4枚")
        prepare.click()
        with ZipFile(download(page, "ZIPを保存")) as archive:
            assert archive.namelist() == ["01.jpg", "02.jpg"]
            assert [archive.read(name) for name in archive.namelist()] == original

    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, default_browser="chromium")
    with open_browser(args.browser) as browser:
        check_outputs(browser, args.url)
        check_export_orientation(browser, args.url)
        check_image_input_recovery(browser, args.url)
    print(f"{args.browser}: output modes, EXIF orientation, retake comparison, large and transparent inputs, and corrupt input recovery passed.")
