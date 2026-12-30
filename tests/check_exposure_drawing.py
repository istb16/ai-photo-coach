"""Check that the chosen brightness scales every tone in the photo like in the preview, also in Safari's engine."""
from browser_support import open_browser, parse_arguments


def main():
    args = parse_arguments(__doc__, default_browser="chromium")
    with open_browser(args.browser) as browser:
        page = browser.new_page()
        assert page.goto(args.url).ok
        difference = page.evaluate("""() => {
            const canvas = document.createElement("canvas");
            canvas.width = 256;
            canvas.height = 1;
            const drawing = canvas.getContext("2d", {alpha: false});
            let largest = 0;
            for (const value of [-2, -1, -0.1, 0, 0.1, 1, 2]) {
                exposure.value = String(value);
                for (let x = 0; x < 256; x += 1) {
                    drawing.fillStyle = `rgb(${x}, ${255 - x}, 128)`;
                    drawing.fillRect(x, 0, 1, 1);
                }
                cameraTools.applyExposure(drawing, canvas, cameraTools.exposureFactor());
                const pixels = drawing.getImageData(0, 0, 256, 1).data;
                for (let x = 0; x < 256; x += 1) {
                    [x, 255 - x, 128].forEach((tone, channel) => {
                        const expected = Math.min(255, tone * cameraTools.exposureFactor());
                        largest = Math.max(largest, Math.abs(pixels[x * 4 + channel] - expected));
                    });
                }
            }
            return largest;
        }""")
        assert difference <= 2, difference
    print(f"{args.browser}: brightness in the photo passed.")


if __name__ == "__main__":
    main()
