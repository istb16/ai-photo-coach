"""The simulated camera scene that the framing checks share."""
from browser_support import PHONE, canvas_camera, simulated_detector


def keep_controls(page):
    """Show the settings and restart their hide timer, so the steps that follow can use them."""
    page.evaluate("showCameraControls()")


def open_composition_page(browser, url):
    """Open the app with a drawn camera picture, and with `testSubjects`, `testFaces` and `testOutline` as what is detected."""
    page = browser.new_page(**PHONE)
    page.add_init_script(canvas_camera(800, 600, """
        drawing.fillStyle = window.darkFrame ? "#101010" : "#b2c1b5";
        drawing.fillRect(0, 0, 800, 600);
        if (window.paintSubjects && !window.darkFrame) {
            // Something must stand out from the background where the simulated detector reports it.
            const [x, y, width, height] = frameCrop();
            drawing.fillStyle = "#e8b48c";
            for (const subject of [...window.testSubjects, window.testOutline]) {
                if (!subject) continue;
                drawing.fillRect(x + subject.left * width, y + subject.top * height,
                    subject.width * width, subject.height * height);
            }
        }
        if (window.clippedFrame) {
            drawing.fillStyle = "#ad3925";
            drawing.fillRect(90, 120, 220, 360);
        }
        if (window.plushScene) {
            drawing.fillStyle = "#ad3925";
            drawing.fillRect(295, 340, 90, 145);
            drawing.fillStyle = "#305094";
            drawing.fillRect(430, 100, 100, 150);
        }
    """))
    page.add_init_script("""
        window.darkFrame = false;
        window.testSubjects = [];
        window.testFaces = [];
        window.testOutline = undefined;
    """ + simulated_detector("""{
        frame: ({outline}) => {
            window.sentOutline = outline;
            return {subjects: window.testSubjects, faces: window.testFaces, outline: outline ? window.testOutline : undefined};
        },
    }"""))
    assert page.goto(url).ok
    return page
