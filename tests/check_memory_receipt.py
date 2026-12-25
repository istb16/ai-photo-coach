"""Verify local receipt creation, date choices, privacy and navigation in Chromium."""
import argparse
from base64 import b64encode
from io import BytesIO
import os
from time import perf_counter
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from check_photo_practice import photo
from check_photo_privacy import FIXTURES, GPS_PHOTO, check_jpeg, download


def check_receipt(page, url):
    requests, errors = [], []
    page.on("request", lambda request: requests.append(request.url) if urlsplit(request.url).scheme in {"http", "https"} else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    assert page.goto(url, wait_until="networkidle").ok
    page.get_by_role("button", name="見本で試す").click()
    editor_jpeg = download(page, "JPEGを保存").read_bytes()
    initial_requests = len(requests)
    receipt = page.get_by_role("button", name="思い出レシート")
    receipt.click()
    expect(page.locator("#output-modes")).to_be_hidden()
    upload = page.locator("#receipt-input")
    count = page.locator("#receipt-count")
    date = page.get_by_label("レシートの日付（任意）")
    theme = page.get_by_label("テーマ色")
    note = page.get_by_label("思い出のメモ（任意）")
    save = page.get_by_role("button", name="レシートを保存")
    share = page.get_by_role("button", name="レシートを共有")
    preview = page.locator("#receipt-preview")
    design = page.get_by_label("デザイン", exact=True)
    shuffle = page.get_by_role("button", name="別のデザイン")

    upload.set_input_files([photo("private-photo.jpg", (128, 160), color=(174, 46, 32), subject=None)])
    expect(date).to_have_value("")
    expect(page.locator("#receipt-date-help")).to_contain_text("撮影日はありません")
    expect(preview).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    expect(share).to_be_hidden()
    first = download(page, "レシートを保存")
    check_jpeg(first, (1080, 1440))
    expect(design).to_have_value("magazine")
    red, green, blue = bytes.fromhex(theme.input_value()[1:])
    assert red > green + 80 and red > blue + 80

    upload.set_input_files([
        photo("later.jpg", (170, 128), "2025:05:09", color=(25, 55, 186), subject=None),
        photo("earlier.jpg", (128, 128), "2025:05:01"),
        {"name": "broken.jpg", "mimeType": "image/jpeg", "buffer": b"broken picture"},
    ])
    expect(count).to_have_text("選択 4 / 8枚 · 読み取り済み 3枚 · 読み込めない写真 1枚")
    expect(date).to_have_value("2025-05-01〜2025-05-09")
    expect(page.locator("#receipt-list")).to_contain_text("読み込めませんでした")
    named = download(page, "レシートを保存").read_bytes()
    date.fill("")
    assert download(page, "レシートを保存").read_bytes() != named
    date.fill("2025-05-05")
    expect(page.get_by_role("button", name="写真の撮影日を使う")).to_be_visible()
    page.get_by_role("button", name="写真の撮影日を使う").click()
    expect(date).to_have_value("2025-05-01〜2025-05-09")
    date.fill("")
    theme.fill("#126a54")
    note.fill("窓の近くで撮った写真")
    custom = download(page, "レシートを保存")
    expect(theme).to_have_value("#126a54")
    design.select_option("postcard")
    postcard = download(page, "レシートを保存").read_bytes()
    assert postcard != custom
    page.evaluate("Math.random = () => 0")
    shuffle.click()
    expect(design).to_have_value("fullbleed")
    fullbleed = download(page, "レシートを保存").read_bytes()
    assert fullbleed != postcard
    assert preview.evaluate("(canvas) => canvas.toDataURL('image/jpeg', 0.92).split(',')[1]") == b64encode(fullbleed).decode()
    note.fill("")
    assert download(page, "レシートを保存").read_bytes() != custom.read_bytes()
    page.get_by_role("button", name="写真の色に戻す").click()
    expect(theme).not_to_have_value("#126a54")

    page.get_by_role("button", name="broken.jpgをレシートから除外").click()
    with ZipFile(FIXTURES) as archive:
        large = archive.read("05-large-8064x6048.jpg")
        gps = archive.read(GPS_PHOTO)
    started = perf_counter()
    upload.set_input_files([
        *(photo(f"extra-{i}.jpg", (240, 135) if i % 2 else (135, 240)) for i in range(4)),
        {"name": "large.jpg", "mimeType": "image/jpeg", "buffer": large},
        {"name": "overflow-gps.jpg", "mimeType": "image/jpeg", "buffer": gps},
    ])
    expect(count).to_contain_text("選択 8 / 8枚 · 読み取り済み 8枚")
    expect(count).to_contain_text("上限を超えた写真は追加していません")
    expect(page.locator("#receipt-list")).not_to_contain_text("overflow-gps.jpg")
    expect(save).to_be_enabled()
    expect(page.get_by_role("button", name="レシートに写真を追加")).to_be_disabled()
    print(f"Chromium: render receipt with eighth photo 8064×6048: {perf_counter() - started:.2f} s.")
    expect(date).to_have_value("")
    page.get_by_role("button", name="large.jpgをレシートから除外").click()
    expect(count).to_contain_text("読み取り済み 7枚")
    expect(save).to_be_enabled()
    upload.set_input_files({"name": "gps-source.jpg", "mimeType": "image/jpeg", "buffer": gps})
    expect(count).to_contain_text("読み取り済み 8枚")
    exported = download(page, "レシートを保存")
    check_jpeg(exported, (1080, 1440))
    with Image.open(exported) as image:
        assert not image.getexif()
    assert b"gps-source.jpg" not in exported.read_bytes()
    assert b"private-photo.jpg" not in exported.read_bytes()

    page.evaluate("window.receiptCanShare = true")
    note.fill("共有するレシート")
    expect(share).to_be_visible()
    assert page.evaluate("window.receiptShares.length") == 0
    share.click()
    assert page.evaluate("window.receiptShares") == [{"name": "ai-photo-coach-memory-receipt.jpg", "type": "image/jpeg"}]
    page.get_by_role("button", name="カメラで撮る").click()
    expect(page.locator("#camera-view")).to_be_visible()
    expect(page.locator("#camera-video")).to_have_js_property("srcObject", None)
    receipt.click()
    expect(count).to_contain_text("読み取り済み 8枚")
    expect(design).to_have_value("fullbleed")
    page.get_by_role("button", name="レシートをやめる").click()
    expect(page.locator("#editor-view")).to_be_visible()
    expect(page.locator("#output-modes")).to_be_visible()
    assert download(page, "JPEGを保存").read_bytes() == editor_jpeg
    receipt.click()
    expect(count).to_have_text("選択 0 / 8枚 · 読み取り済み 0枚")
    expect(preview).to_be_hidden()
    page.set_viewport_size({"width": 320, "height": 740})
    check_photo_controls(page, upload, preview, design, save)
    page.set_viewport_size({"width": 390, "height": 844})
    page.get_by_role("button", name="レシートをやめる").click()
    receipt.click()
    check_oriented_photo(page, upload, design, save)
    assert len(requests) == initial_requests, requests[initial_requests:]
    assert page.evaluate("() => localStorage.length === 0 && sessionStorage.length === 0")
    assert not errors, errors


def check_photo_controls(page, upload, preview, design, save):
    def split_photo(name, size, vertical=False):
        width, height = size
        image = Image.new("RGB", size, "#d92a36")
        image.paste("#2967d9", (0, height // 2, width, height) if vertical else
                    (width // 2, 0, width, height))
        with BytesIO() as stream:
            image.save(stream, "PNG")
            return {"name": name, "mimeType": "image/png", "buffer": stream.getvalue()}

    def center_color():
        return preview.evaluate("""canvas => Array.from(canvas.getContext("2d").getImageData(540, 720, 1, 1).data)""")

    upload.set_input_files(split_photo("left-right.png", (168, 200)))
    crop = page.get_by_label("切り抜きを調整する写真")
    position = page.get_by_label("残す位置（左右）")
    expect(position).to_have_value("50")
    expect(page.get_by_role("button", name="left-right.pngを前へ")).to_be_disabled()
    expect(page.get_by_role("button", name="left-right.pngを後ろへ")).to_be_disabled()
    position.press("Home")
    left = download(page, "レシートを保存").read_bytes()
    red, _, blue, _ = center_color()
    assert red > blue + 100
    position.press("End")
    right = download(page, "レシートを保存").read_bytes()
    red, _, blue, _ = center_color()
    assert blue > red + 100 and left != right
    design.select_option("postcard")
    expect(position).to_have_value("100")
    design.select_option("magazine")
    assert download(page, "レシートを保存").read_bytes() == right

    upload.set_input_files(photo("plain.jpg", (168, 200), color=(30, 155, 66), subject=None))
    ordered = download(page, "レシートを保存").read_bytes()
    expect(crop.locator("option").first).to_have_text("1. left-right.png")
    expect(page.locator("#receipt-crop-adjust")).to_be_hidden()
    page.get_by_role("button", name="plain.jpgを前へ").press("Enter")
    expect(page.get_by_role("button", name="plain.jpgを後ろへ")).to_be_focused()
    assert download(page, "レシートを保存").read_bytes() != ordered
    expect(crop.locator("option").first).to_have_text("1. plain.jpg")
    expect(crop.locator("option:checked")).to_have_text("2. left-right.png")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.get_by_role("button", name="plain.jpgを後ろへ").click()
    assert download(page, "レシートを保存").read_bytes() == ordered
    page.get_by_role("button", name="plain.jpgをレシートから除外").click()
    assert download(page, "レシートを保存").read_bytes() == right
    expect(position).to_have_value("100")
    page.get_by_role("button", name="中央に戻す").click()
    expect(position).to_have_value("50")
    assert download(page, "レシートを保存").read_bytes() != right

    page.get_by_role("button", name="left-right.pngをレシートから除外").click()
    upload.set_input_files(split_photo("top-bottom.png", (130, 200), vertical=True))
    position = page.get_by_label("残す位置（上下）")
    expect(position).to_have_value("50")
    position.press("Home")
    expect(save).to_be_enabled()
    red, _, blue, _ = center_color()
    assert red > blue + 100
    position.press("End")
    jpeg = download(page, "レシートを保存").read_bytes()
    red, _, blue, _ = center_color()
    assert blue > red + 100
    assert preview.evaluate("(canvas) => canvas.toDataURL('image/jpeg', 0.92).split(',')[1]") == b64encode(jpeg).decode()


def check_oriented_photo(page, upload, design, save):
    with BytesIO() as stream:
        metadata = Image.Exif()
        metadata[0x0112] = 6
        Image.new("RGB", (240, 135), "#572e78").save(stream, "JPEG", exif=metadata)
        encoded = stream.getvalue()
    page.evaluate("""() => {
      window.receiptImageSizes = [];
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...arguments_) {
        if (this.canvas.id === "receipt-preview") receiptImageSizes.push([source.width, source.height]);
        return draw.call(this, source, ...arguments_);
      };
    }""")
    upload.set_input_files({"name": "orientation.jpg", "mimeType": "image/jpeg", "buffer": encoded})
    expect(save).to_be_enabled()
    assert page.evaluate("window.receiptImageSizes.at(-1)") == [135, 240]
    expect(design).to_have_value("magazine")


def check_layout_matrix(page):
    result = page.evaluate("""() => {
      const colors = ["#d62e42", "#2866bb", "#298a45", "#dd891c",
                      "#754bb2", "#25878d", "#c44587", "#685131"];
      const canvas = document.createElement("canvas");
      const variants = Array.from(document.querySelector("#receipt-design").options, option => option.value);
      function assert(condition, reason) {
        if (!condition) throw new Error(reason);
      }
      function source(width, height, fill) {
        const image = document.createElement("canvas");
        image.width = width;
        image.height = height;
        const context = image.getContext("2d");
        context.fillStyle = fill;
        context.fillRect(0, 0, width, height);
        return image;
      }
      function check(images, style, metadata = true) {
        const options = {
          style, color: "#a85d38",
          date: metadata ? "2025-05-01〜2025-12-15 / 東京" : "",
          note: metadata ? "カフェ・旅の記録 / Blue Hour 123　雨上がりの窓辺で撮影。".repeat(2) : "",
        };
        const layout = receiptDesign.draw(canvas, images, options);
        const { area, frames, text, metadataHeight, metadataY, angle, center, internal, rail } = layout;
        const rotate = (x, y) => {
          const dx = x - center.x;
          const dy = y - center.y;
          return [center.x + dx * Math.cos(angle) - dy * Math.sin(angle),
                  center.y + dx * Math.sin(angle) + dy * Math.cos(angle)];
        };
        const context = canvas.getContext("2d");
        const epsilon = 0.01;
        assert(frames.length === images.length, "all photos are placed");
        assert(Boolean(metadataHeight) === metadata, "empty metadata does not reserve space");
        assert(internal === (style === "gallery" && metadata && images.length > 1), "grid uses an internal text band");
        assert(Boolean(angle) === (style === "film"), "slant tilts the photo group");
        assert(Boolean(rail) === (style === "fullbleed" && metadata), "type frame places the date along the edge");
        let covered = 0;
        frames.forEach((frame, index) => {
          const { x, y, width, height } = frame;
          assert(width > 0 && height > 0 && x >= area.x - epsilon && y >= area.y - epsilon &&
                 x + width <= area.x + area.width + epsilon &&
                 y + height <= area.y + area.height + epsilon, "frame fits its image area");
          for (const other of frames.slice(0, index)) {
            assert(x + width <= other.x + epsilon || other.x + other.width <= x + epsilon ||
                   y + height <= other.y + epsilon || other.y + other.height <= y + epsilon, "no overlapping frames");
          }
          const ratio = width / height / (images[index].width / images[index].height);
          assert(frame.crop === (Math.min(ratio, 1 / ratio) >= 0.8), "at most 20% center crop");
          for (const [cornerX, cornerY] of [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]) {
            const [outX, outY] = rotate(cornerX, cornerY);
            assert(outX >= -epsilon && outX <= canvas.width + epsilon &&
                   outY >= -epsilon && outY <= canvas.height + epsilon, "transformed frame fits canvas");
          }
          if (internal) {
            assert(y + height <= metadataY + epsilon || y >= metadataY + metadataHeight - epsilon,
                   "text band separates the photo rows");
          }
          const [centerX, centerY] = rotate(x + width / 2, y + height / 2);
          const sampled = context.getImageData(Math.floor(centerX), Math.floor(centerY), 1, 1).data;
          const expected = colors[index].slice(1).match(/../g).map(value => parseInt(value, 16));
          assert(expected.every((value, channel) => Math.abs(value - sampled[channel]) < 4),
                 "the frame contains the expected photo");
          covered += width * height;
        });
        const photoArea = area.width * (area.height - (internal ? metadataHeight : 0));
        assert(covered / photoArea > 0.89, "no unoccupied image slots");
        for (const block of text) {
          context.font = block.font;
          block.lines.forEach((line, index) => {
            const bounds = context.measureText(line);
            assert(bounds.width <= block.maxWidth + epsilon, "text remains in its available width");
            assert(block.y + block.step * (index + 1) <= metadataY + metadataHeight, "text fits its band");
          });
        }
        return canvas.toDataURL("image/jpeg", 0.55);
      }
      let designs = 0;
      for (let count = 1; count <= 8; count += 1) {
        for (let landscapes = 0; landscapes <= count; landscapes += 1) {
          // Distribute landscape images through the list to exercise ordered mixed layouts.
          const images = colors.slice(0, count).map((fill, index) => {
            const landscape = Math.floor((index + 1) * landscapes / count) > Math.floor(index * landscapes / count);
            return landscape ? source(240, 135, fill) : source(135, 240, fill);
          });
          const rendered = new Set(variants.map(style => check(images, style)));
          assert(rendered.size === variants.length, "the five styles render differently");
          designs += rendered.size;
        }
      }
      const unusual = [[120, 120], [520, 32], [32, 520], [260, 121], [130, 190]]
        .map(([width, height], index) => source(width, height, colors[index]));
      const noMetadata = new Set(variants.map(style => check(unusual, style, false)));
      assert(noMetadata.size === variants.length, "styles differ with no date or note");
      for (const style of variants) check(unusual, style);
      return designs;
    }""")
    assert result == 220
    print("Chromium: rendered and verified all 220 count/orientation/design combinations plus unusual aspect ratios.")



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        page.add_init_script("""
            window.receiptCanShare = false;
            window.receiptShares = [];
            navigator.canShare = () => window.receiptCanShare;
            navigator.share = async ({files}) => {
                window.receiptShares.push({name: files[0].name, type: files[0].type});
            };
        """)
        check_receipt(page, args.url)
        check_layout_matrix(page)
        browser.close()
    print("Chromium: memory receipt ordering, crop controls, date, palette, metadata, sharing and navigation passed.")
