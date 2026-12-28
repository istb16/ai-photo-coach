"""Check when each camera suggestion appears, how one is chosen, and that it reaches the screen and the photo note."""
from playwright.sync_api import expect

from browser_support import (
    PHONE, canvas_camera, detected_face as face, open_browser, open_camera, parse_arguments, record_errors,
    set_camera_option, simulated_detector, start_camera,
)


# A scene as checkFrame() describes it: an evenly lit room with a well-placed subject.
HELPERS = """
    window.testScene = (changes = {}) => {
        const scene = {
            genre: "auto", intent: undefined, preset: undefined,
            subject: {left: 0.3, top: 0.25, width: 0.4, height: 0.5, kind: "person", confidence: 0.9},
            light: {mean: 125, center: 125, surroundings: 125, brightShare: 0, clipped: null},
            comparison: {darkest: 90, highlights: 180, lightest: 180, around: 120, colorGap: 60, colorsAround: 0.2, colorsInside: 0.2, detail: 0.1, variety: 0.1},
            // Without the outline model, the frame decides.
            sides: null,
            faces: [], tilt: 0, shake: 0, exposureChanged: false, lightOnly: false,
        };
        const {subject, light, comparison, ...rest} = changes;
        if (rest.sides === "unknown") rest.sides = undefined;
        Object.assign(scene, rest);
        for (const [name, change] of Object.entries({subject, light, comparison})) {
            if (change === null) scene[name] = null;
            else if (change) scene[name] = {...scene[name], ...change};
        }
        scene.preset = compositionPresets[scene.genre]?.[scene.intent];
        return scene;
    };
    // Paint a small sample the way the camera would deliver it. `color` gets a position from 0 to 1.
    window.testPixels = (color) => {
        const pixels = new Uint8ClampedArray(48 * 64 * 4);
        for (let y = 0; y < 64; y += 1) {
            for (let x = 0; x < 48; x += 1) pixels.set([...color(x / 48, y / 64, x, y), 255], (y * 48 + x) * 4);
        }
        return pixels;
    };
    window.testCertainty = (name, scene) => suggestions[name].when(scene, false);
    undefined;
"""

WINDOW = {"share": 0.15, "left": 0.5, "top": 0, "width": 0.5, "height": 0.3}
FULL_BODY = {"genre": "person", "intent": "full"}
UPPER = {"genre": "person", "intent": "upper"}
GAZE = {"genre": "person", "intent": "gaze"}
DARK_FACE = face(0.4, 0.25, light={"face": 45, "around": 180})
BUSY = {"detail": 0.6, "variety": 0.3}
SHADED = {"lightest": 25, "around": 150}
ALIKE = {"colorGap": 8, "colorsAround": 0.95, "colorsInside": 0.9}
# Both sides of an outline: a lit subject that stands out, and one for each suggestion.
STANDS_OUT = {"unclear": 0.1, "lightest": 190, "around": 120, "edgeGap": 45, "alikeInside": 0.1, "alikeAround": 0.1,
              "unevenInside": 10, "unevenAround": 10}
DARK_OUTLINE = {**STANDS_OUT, "lightest": 15, "around": 150}
HIDDEN = {**STANDS_OUT, "unclear": 0.3, "edgeGap": 15, "alikeInside": 0.8, "alikeAround": 0.8}
AMONG_THINGS = {**STANDS_OUT, "unclear": 0.9}
NO_OUTLINE = {"unclear": 40, "lightest": None, "around": None, "edgeGap": None, "alikeInside": None, "alikeAround": None,
              "unevenInside": None, "unevenAround": None}
# A silhouette against the sky, whose frame is mostly sky.
AGAINST_SKY = {"darkest": 12, "lightest": 180, "around": 150}
SIMILAR = {"colorGap": 30, "colorsAround": 0.6, "colorsInside": 0.5}
ROW = [face(left, 0.3, height=0.12) for left in (0.3, 0.45, 0.6)]

# For each suggestion: scenes that show it, scenes with nothing to improve, and scenes where the camera cannot tell.
CASES = {
    "edge": (
        [{"subject": {"left": 0.01}}, {"subject": {"top": 0.02}}, {"subject": {"left": 0.01, "width": 0.98, "kind": "vehicle"}},
         {"subject": {"top": 0.55, "height": 0.44, "kind": "food"}}],
        # A person who reaches both sides, such as hands held close, fills the picture on purpose.
        [{}, {"subject": {"top": 0.3, "height": 0.7}}, {"subject": {"left": 0.01, "width": 0.98}}],
        [{"subject": None}, {"subject": {"left": 0.01, "people": 3}}, {"subject": {"left": 0.01}, **UPPER}, {"subject": {"left": 0.01}, "faces": [face(0.4, 0.25)]},
         {"subject": {"left": 0.01, "kind": "food"}, "genre": "food", "intent": "detail"}],
    ),
    "fullEdge": (
        [{**FULL_BODY, "subject": {"top": 0.02, "height": 0.8}}, {**FULL_BODY, "subject": {"top": 0.2, "height": 0.79}}],
        [{**FULL_BODY, "subject": {"top": 0.1, "height": 0.8}}],
        [{"subject": {"top": 0.02}}, {"genre": "person", "intent": "upper", "subject": {"top": 0.02}}],
    ),
    "headTight": (
        [{"faces": [face(0.4, 0.03)]}, {**UPPER, "faces": [face(0.4, 0.03)]}, {"faces": [*ROW, face(0.75, 0.02)]}],
        [{"faces": [face(0.4, 0.2)]}, {"faces": ROW}],
        [{}, {"faces": [face(0.1, 0.03, height=0.6)]}],
    ),
    "headWide": (
        [{"faces": [face(0.4, 0.6)]}, {**FULL_BODY, "subject": {"top": 0.4, "height": 0.52}, "faces": [face(0.45, 0.42, height=0.1)]}],
        [{"faces": [face(0.4, 0.25)]}, {**FULL_BODY, "faces": [face(0.45, 0.42, height=0.1)]}],
        [{}, {"faces": [face(0.4, 0.6, height=0.08)]}, {**UPPER, "faces": [face(0.4, 0.6)]}],
    ),
    "eyesLow": (
        [{**UPPER, "faces": [face(0.4, 0.45)]}, {**GAZE, "faces": [face(0.4, 0.45)]}],
        [{**UPPER, "faces": [face(0.4, 0.25)]}],
        [UPPER, {"faces": [face(0.4, 0.45)]}, {**FULL_BODY, "faces": [face(0.4, 0.45)]}, {**UPPER, "faces": [face(0.1, 0.4, height=0.5)]}],
    ),
    "eyesHigh": (
        [{**UPPER, "faces": [face(0.4, 0.12)]}],
        [{**UPPER, "faces": [face(0.4, 0.25)]}],
        [UPPER, {"faces": [face(0.4, 0.12)]}],
    ),
    "gazeRight": (
        [{**GAZE, "faces": [face(0.6, 0.25, turn=0.3)]}, {"faces": [face(0.8, 0.25, turn=0.3)]}],
        [{**GAZE, "faces": [face(0.24, 0.25, turn=0.3)]}, {**GAZE, "faces": [face(0.24, 0.25, turn=-0.3)]},
         {"faces": [face(0.6, 0.25, turn=0.3)]}],
        [GAZE, {**GAZE, "faces": [face(0.6, 0.25, turn=0.3)], "subject": {"people": 2}}, {**GAZE, "faces": [face(0.6, 0.25)]}, {**UPPER, "faces": [face(0.8, 0.25, turn=0.3)]}],
    ),
    "gazeLeft": (
        [{**GAZE, "faces": [face(0.24, 0.25, turn=-0.3)]}],
        [{**GAZE, "faces": [face(0.6, 0.25, turn=-0.3)]}],
        [GAZE, {**GAZE, "faces": [face(0.24, 0.25)]}],
    ),
    "groupEdge": (
        [{"faces": [face(0.02, 0.3, height=0.12), *ROW]},
         # Without a face for everyone, the frame around the group shows whether one end is cut.
         {"subject": {"left": 0.01, "people": 3}}, {"subject": {"left": 0.59, "people": 4}, "faces": ROW},
         {**FULL_BODY, "subject": {"left": 0.01, "people": 2}}],
        [{"faces": ROW}, {"faces": [face(0.05, 0.3), face(0.6, 0.3)]}, {"subject": {"people": 3}},
         {"subject": {"left": 0.01, "people": 3}, "faces": ROW},
         # A group that reaches both sides fills the picture on purpose, or is a crowd.
         {"subject": {"left": 0.01, "width": 0.98, "people": 6}}],
        [{}, {"faces": [face(0.02, 0.3)]}, {**UPPER, "subject": {"left": 0.01, "people": 3}},
         {"subject": {"left": 0.01, "people": 2}, "faces": [face(0.4, 0.25)]}],
    ),
    "groupGap": (
        [{"faces": [face(left, 0.3, height=0.1) for left in (0.12, 0.24, 0.36, 0.78)]}],
        [{"faces": ROW}],
        # Players and passers-by are small or look elsewhere, and are not asked to move closer.
        [{}, {"faces": [face(0.1, 0.3), face(0.7, 0.3)]},
         {"faces": [face(left, 0.3, height=0.06) for left in (0.12, 0.24, 0.36, 0.78)]},
         {"faces": [face(left, 0.3, height=0.1, turn=0.3) for left in (0.12, 0.24, 0.36, 0.78)]}],
    ),
    "right": (
        [{"subject": {"left": 0.5}}, {"subject": {"left": 0.4}, "genre": "object", "intent": "left"},
         {"subject": {"left": 0.55, "kind": "animal"}}],
        # Animals and vehicles may leave room ahead of them.
        [{}, {"subject": {"left": 0.47, "kind": "animal"}}, {"subject": {"left": 0.47, "kind": "vehicle"}}, {"subject": {"left": 0.1}}, {"subject": {"left": 0.47}, "genre": "object", "intent": "right"}],
        # Turning right would push out someone on the left.
        [{"subject": None}, {"subject": {"left": 0.5}, **FULL_BODY}, {"subject": {"left": 0.5, "company": {"left": True}}}],
    ),
    "left": (
        [{"subject": {"left": 0.1}}, {"genre": "object", "intent": "right"}, {"subject": {"left": 0.1, "company": {"left": True}}}],
        [{}, {"subject": {"left": 0.5}}],
        [{"subject": None}, {"subject": {"left": 0.1, "company": {"right": True}}}],
    ),
    "up": (
        [{"subject": {"top": 0.05}}],
        [{}, {"subject": {"top": 0.45}}],
        [{"subject": None}, {"subject": {"top": 0.05}, "genre": "food", "intent": "plate"}, {"subject": {"top": 0.05, "company": {"below": True}}}],
    ),
    "down": (
        [{"subject": {"top": 0.45}}],
        [{}, {"subject": {"top": 0.05}}],
        [{"subject": None}, {"subject": {"top": 0.45, "company": {"above": True}}}],
    ),
    "closer": (
        [{"subject": {"width": 0.2, "height": 0.2}},
         {"subject": {"width": 0.2, "height": 0.2, "kind": "food"}, "genre": "food", "intent": "detail"},
         {**UPPER, "faces": [face(0.45, 0.3, height=0.07)]}],
        [{}, {"subject": {"width": 0.2}}, {**UPPER, "faces": [face(0.4, 0.25)]}],
        [{"subject": None}, {"subject": {"width": 0.2, "height": 0.2}, "genre": "object", "intent": "left"}],
    ),
    "dark": (
        [{"light": {"mean": 40}}],
        [{}, {"light": {"mean": 70}}],
        [{"light": {"mean": 40}, "exposureChanged": True}],
    ),
    "faceDark": (
        [{"faces": [DARK_FACE]}, {**UPPER, "faces": [DARK_FACE]}],
        # A darker face in ordinary light, and a group where only one person is in the shade.
        [{"faces": [face(0.4, 0.25, light={"face": 65, "around": 120})]}, {"faces": [DARK_FACE, face(0.6, 0.25)]}],
        [{}, {"faces": [DARK_FACE], "exposureChanged": True}],
    ),
    "shade": (
        [{"comparison": SHADED}, {"comparison": SHADED, "subject": {"people": 3}},
         {"comparison": AGAINST_SKY, "sides": DARK_OUTLINE}, {"comparison": SHADED, "sides": NO_OUTLINE},
         # The outline surrounds the window behind the person.
         {"comparison": SHADED, "sides": {**STANDS_OUT, "lightest": 250, "around": 2}}],
        # Dark clothes with lit skin, and a person who is as dark as an evening scene.
        [{}, {"comparison": {"lightest": 90, "around": 200}}, {"comparison": {"lightest": 30, "around": 60}},
         # The outline shows lit skin that the frame missed.
         {"comparison": SHADED, "sides": STANDS_OUT}, {"comparison": AGAINST_SKY, "sides": {**DARK_OUTLINE, "lightest": 60}}],
        [{"comparison": SHADED, "sides": "unknown"}, {"comparison": SHADED, "subject": {"kind": "food"}}, {"comparison": SHADED, "subject": {"kind": "phone"}},
         {"comparison": SHADED, "subject": {"kind": None}}, {"comparison": {**SHADED, "lightest": None}},
         {"comparison": SHADED, "exposureChanged": True}, {"comparison": None},
         # Dark clothes without a head, and a face that shows the light itself.
         {"comparison": SHADED, "subject": {"top": 0}}, {"comparison": SHADED, "faces": [face(0.4, 0.25)]}],
    ),
    "backlit": (
        [{"subject": None, "light": {"center": 60, "surroundings": 160}}],
        [{"subject": None}, {"subject": None, "light": {"center": 115, "surroundings": 200}}],
        [{"light": {"center": 60, "surroundings": 160}},
         {"subject": None, "light": {"center": 60, "surroundings": 160}, "faces": ROW}],
    ),
    "bright": (
        [{"light": {"brightShare": 0.5}}],
        [{}, {"light": {"brightShare": 0.3}}],
        [{"light": {"brightShare": 0.5}, "exposureChanged": True}],
    ),
    "blown": (
        [{"light": {"clipped": WINDOW}}, {"light": {"clipped": {**WINDOW, "left": 0, "width": 1}}, "genre": "landscape", "subject": None}],
        [{}, {"light": {"clipped": {**WINDOW, "share": 0.03}}}],
        # Lamps at night, a white tabletop, a white backdrop, and a bright thing chosen as the subject.
        [{"light": {"mean": 60, "clipped": WINDOW}}, {"light": {"clipped": {**WINDOW, "top": 0.6}}},
         {"light": {"clipped": {**WINDOW, "share": 0.6}}},
         {"light": {"clipped": {**WINDOW, "left": 0.35, "top": 0.3, "width": 0.3, "height": 0.4}}}],
    ),
    "tilt": (
        [{"tilt": 4}, {"tilt": -4}],
        [{}, {"tilt": 1.5}],
        [{"tilt": None}, {"tilt": 25}],
    ),
    "shake": (
        [{"shake": 1.5}, {"shake": 0.7, "light": {"mean": 70}}],
        [{}, {"shake": 0.7}],
        [{"shake": None}],
    ),
    "blend": (
        [{"comparison": ALIKE}, {"comparison": ALIKE, "sides": {**STANDS_OUT, "edgeGap": 25}, "subject": {"kind": "drink"}},
         {"comparison": SIMILAR, "sides": HIDDEN}, {"comparison": SIMILAR, "sides": HIDDEN, "subject": {"kind": "animal"}}],
        [{"comparison": ALIKE, "sides": STANDS_OUT}, {"comparison": ALIKE, "sides": NO_OUTLINE}, {"comparison": SIMILAR},
         {"comparison": SIMILAR, "sides": HIDDEN, "subject": {"kind": "phone"}},
         {"comparison": SIMILAR, "sides": {**HIDDEN, "alikeInside": 0.4}}, {"comparison": SIMILAR, "sides": {**HIDDEN, "alikeAround": 0.3}},
         # A clear outline, and bright and dark parts on either side.
         {"comparison": ALIKE, "sides": {**HIDDEN, "unclear": 0.1}}, {"comparison": ALIKE, "sides": {**HIDDEN, "unevenInside": 25}},
         {"comparison": ALIKE, "sides": {**HIDDEN, "unevenAround": 25}},
         {}, {"comparison": {**ALIKE, "colorsAround": 0.5}}, {"comparison": {**ALIKE, "colorsInside": 0.5}},
         {"comparison": {**ALIKE, "colorGap": 30}}],
        [{"comparison": ALIKE, "sides": "unknown"}, {"subject": None, "comparison": None}, {"comparison": ALIKE, "light": {"mean": 60}},
         {"subject": {"people": 2}, "comparison": ALIKE}, {"subject": {"kind": "main"}, "comparison": ALIKE}],
    ),
    "clutter": (
        [{"comparison": BUSY}, {"comparison": BUSY, "subject": {"kind": "main"}, "genre": "object"},
         {"comparison": {"detail": 0.45, "variety": 0.17}, "sides": AMONG_THINGS}],
        [{"comparison": BUSY, "sides": STANDS_OUT}, {"comparison": {"detail": 0.45, "variety": 0.17}},
         {}, {"comparison": {**BUSY, "detail": 0.35}}, {"comparison": {**BUSY, "variety": 0.1}}],
        [{"comparison": BUSY, "sides": "unknown"}, {"subject": None, "comparison": None}, {"comparison": BUSY, "genre": "landscape"},
         {"comparison": BUSY, "subject": {"kind": "food"}}, {"comparison": BUSY, "subject": {"kind": "dish"}},
         {"comparison": BUSY, "subject": {"kind": "main"}}],
    ),
}


def check_conditions(page):
    names = page.evaluate("Object.keys(suggestions)")
    assert sorted(names) == sorted(CASES), "Every suggestion needs scenes that show it and scenes that do not"
    for name, (shown, settled, unknown) in CASES.items():
        def certainty(changes):
            return page.evaluate("([name, changes]) => testCertainty(name, testScene(changes))", [name, changes])

        assert shown and settled and unknown, name
        for changes in shown:
            assert 0 < (certainty(changes) or 0) <= 1, (name, changes)
        for changes in settled:
            assert certainty(changes) == 0, (name, changes)
        for changes in unknown:
            assert certainty(changes) is None, (name, changes)
    assert page.evaluate("Object.entries(suggestions).every(([name]) => !testCertainty(name, testScene()))")


def check_measurements(page):
    """Measure painted pictures, so the values in the scenes above match what the camera would see."""
    measured = page.evaluate("""() => {
        const subject = {left: 0.3, top: 0.25, width: 0.4, height: 0.5, kind: "person", confidence: 0.9};
        const inside = (x, y) => x >= 0.3 && x < 0.7 && y >= 0.25 && y < 0.75;
        const gray = (level) => [level, level, level];
        const shown = (color, kind = "person") => {
            const pixels = testPixels(color);
            const scene = {...testScene({subject: {kind}}), light: measureLight(pixels, 48, 64), comparison: measureSubject(pixels, 48, 64, subject)};
            return Object.keys(suggestions).filter((name) => testCertainty(name, scene));
        };
        return {
            plain: shown((x, y) => inside(x, y) ? [190, 130, 90] : gray(110)),
            shade: shown((x, y) => inside(x, y) ? gray(35) : gray(190)),
            // A dark person whose frame is mostly bright sky, and a dish that is simply dark.
            silhouette: shown((x, y) => Math.abs(x - 0.5) < 0.1 && y >= 0.25 && y < 0.75 ? gray(12) : gray(200)),
            dark_food: shown((x, y) => inside(x, y) ? gray(30) : gray(200), "food"),
            lit_face_dark_clothes: shown((x, y) => inside(x, y) ? (y < 0.38 ? [215, 170, 140] : gray(30)) : gray(190)),
            blend: shown((x, y) => inside(x, y) ? [130, 126, 120] : gray(126)),
            // Red and white against gray: the averages are alike, the colors are not.
            two_colors: shown((x, y) => inside(x, y) ? (y < 0.5 ? [200, 90, 90] : [60, 160, 160]) : gray(126)),
            // Shelves of different things, and gravel or grass: both are finely detailed.
            clutter: shown((x, y, column, row) => inside(x, y) ? [190, 130, 90]
                : gray(((column >> 3) + (row >> 3) & 1 ? 40 : 140) + ((column >> 1) + (row >> 1) & 1 ? 60 : 0))),
            texture: shown((x, y, column, row) => inside(x, y) ? [190, 130, 90] : gray((column >> 1) + (row >> 1) & 1 ? 60 : 160)),
            window: shown((x, y) => inside(x, y) ? [190, 130, 90] : x > 0.6 && y < 0.24 ? gray(255) : gray(110)),
            tabletop: shown((x, y) => inside(x, y) ? [190, 130, 90] : y > 0.75 ? gray(255) : gray(110)),
            night_lamp: shown((x, y) => x > 0.6 && y < 0.24 ? gray(255) : gray(56)),
            too_close: measureSubject(testPixels(() => gray(100)), 48, 64, {left: 0, top: 0, width: 1, height: 1}),
        };
    }""")
    assert measured == {
        "plain": [], "shade": ["shade"], "silhouette": ["shade"], "dark_food": [], "lit_face_dark_clothes": [], "blend": ["blend"], "two_colors": [], "clutter": ["clutter"], "texture": [],
        "window": ["blown"], "tabletop": [], "night_lamp": [], "too_close": None,
    }, measured


def check_sides(page):
    """Compare painted subjects along an outline, as the detector's worker does."""
    measured = page.evaluate("""async () => {
        const {compareSides} = await import("./outline-comparison.js");
        const size = 80;
        const compare = (belongs, color) => {
            const cells = Array.from({length: size * size}, (_, cell) => [cell % size, Math.floor(cell / size)]);
            const channels = [0, 1, 2].map((channel) => Float32Array.from(cells, (cell) => color(...cell)[channel]));
            return compareSides(Float32Array.from(cells, (cell) => belongs(...cell)), channels, {left: 20, top: 20, right: 60, bottom: 60}, size);
        };
        const inside = (x, y) => Math.hypot(x - 40, y - 40) < 18;
        const gray = (level) => [level, level, level];
        return {
            silhouette: compare((x, y) => Number(inside(x, y)), (x, y) => gray(inside(x, y) ? 10 : 200)),
            hidden: compare((x, y) => Number(inside(x, y)), (x, y) => [126, 112, 92].map((value) => value + (x * 7 + y * 3) % 40)),
            undecided: compare((x, y) => inside(x, y) ? 0.5 : 0, () => gray(120)),
            nothing: compare(() => 0, () => gray(120)),
        };
    }""")
    silhouette, hidden = measured["silhouette"], measured["hidden"]
    assert round(silhouette["lightest"]) == 10 and round(silhouette["around"]) == 200 and silhouette["unclear"] == 0, silhouette
    assert silhouette["edgeGap"] > 60 and silhouette["alikeInside"] == silhouette["alikeAround"] == 0, silhouette
    assert hidden["edgeGap"] < 5 and min(hidden["alikeInside"], hidden["alikeAround"]) > 0.9, hidden
    assert round(silhouette["unevenInside"]) == round(silhouette["unevenAround"]) == 0, silhouette
    assert 3 < hidden["unevenInside"] < 8 and 3 < hidden["unevenAround"] < 8, hidden
    for name in ("undecided", "nothing"):
        assert all(measured[name][part] is None for part in ("lightest", "around", "edgeGap", "alikeInside", "alikeAround", "unevenInside", "unevenAround")), measured[name]
    assert measured["undecided"]["unclear"] > 0.5 and measured["nothing"]["unclear"] == 0, measured


def check_shake(page):
    levels = page.evaluate("""() => {
        // Soft random blobs, like an out-of-focus room.
        let seed = 7;
        const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
        const blobs = Array.from({length: 90}, () =>
            ({x: random() * 72 - 12, y: random() * 88 - 12, size: 2 + random() * 3, level: random() * 160 - 80}));
        const room = (x, y) => blobs.reduce((sum, blob) =>
            sum + blob.level * Math.exp(-((x - blob.x) ** 2 + (y - blob.y) ** 2) / (2 * blob.size ** 2)), 120);
        const run = (paint, interval = 280) => {
            const meter = createShakeMeter();
            for (let step = 0; step < 8; step += 1) {
                meter.add(testPixels((x, y, column, row) => Array(3).fill(paint(column, row, step))), 48, 64, 1000 + step * interval);
            }
            return meter.level();
        };
        const sway = [0, 1.4, -0.4, 1.1, -0.9, 0.8, -1.2, 0.5];
        const jolt = [0, 3, 0.2, 3.1, -0.3, 2.9, 0.1, 3];
        return {
            tripod: run(room),
            steady: run((x, y, step) => room(x + sway[step] / 8, y)),
            shaky: run((x, y, step) => room(x + sway[step], y - sway[step] / 2)),
            jolting: run((x, y, step) => room(x + jolt[step], y)),
            panning: run((x, y, step) => room(x + step * 1.2, y)),
            moving_subject: run((x, y, step) => Math.abs(x - 24) < 9 && Math.abs(y - 34) < 14
                ? room(x + sway[step] * 2, y + 20) : room(x, y)),
            blank_wall: run(() => 150),
            paused: run((x, y, step) => room(x + sway[step], y), 2000),
        };
    }""")
    limits = {name: page.evaluate("(shake) => testCertainty('shake', testScene({shake}))", level)
              for name, level in levels.items()}
    assert limits["shaky"] and limits["jolting"], (levels, limits)
    assert not any(limits[name] for name in ("tripod", "steady", "panning", "moving_subject")), (levels, limits)
    assert levels["blank_wall"] is None and levels["paused"] is None, levels


def check_choice(page):
    """Run the advisor on a clock: one line at a time, no flicker, a short confirmation, and patience."""
    page.evaluate("""() => {
        window.follow = (parts, advisor = createAdvisor(), start = 0) => {
            const seen = [];
            let now = start;
            for (const [changes, seconds] of parts) {
                for (const end = now + seconds * 1000; now < end; now += 280) {
                    const shown = advisor.next(testScene(changes), "resting", now);
                    const text = shown && shown.cue + (shown.fixed ? " fixed" : "");
                    if (seen.at(-1) !== text) seen.push(text);
                }
            }
            return seen;
        };
    }""")

    def follow(*parts):
        return page.evaluate("(parts) => follow(parts)", parts)

    right, left = {"subject": {"left": 0.5}}, {"subject": {"left": 0.1}}
    tilted = {"tilt": 5}
    # Cut-off subjects come first, whatever else could be better.
    everything = {"subject": {"left": 0.0}, "light": {"mean": 30}, "tilt": 6, "shake": 3}
    assert follow([everything, 3]) == [None, "edge"]
    # A fixed suggestion is confirmed briefly before the next one.
    assert follow([{**right, **tilted}, 3], [tilted, 4], [{}, 4]) == [
        None, "right", "right fixed", "tilt", "tilt fixed", "resting"]
    # Nothing is confirmed when the subject left, or when it only moved to the other side.
    assert follow([right, 3], [{"subject": None}, 3]) == [None, "right", "resting"]
    assert follow([right, 3], [left, 3]) == [None, "right", "left"]
    # Values around the limit and single odd frames change nothing.
    around = [[{"subject": {"left": 0.3 + shift}}, 0.28] for shift in (0.13, 0.1, 0.125, 0.09, 0.13, 0.1) * 3]
    assert follow([right, 1], *around) == [None, "right"]
    assert follow([right, 1], [left, 0.28], [right, 1], [{"subject": None}, 0.28], [right, 1]) == [None, "right"]
    # An ignored suggestion makes room, returns once, and then stays away.
    assert follow([tilted, 60]) == [None, "tilt", "resting", "tilt", "resting"]
    assert follow([{**right, **tilted}, 60])[:5] == [None, "right", "tilt", "resting", "right"]
    # Following a suggestion clears what was ignored before.
    again = follow([tilted, 12], [{}, 1], [tilted, 11], [{}, 3], [tilted, 12])
    assert again.count("tilt") == 3 and "tilt fixed" in again, again
    # Switching the frame keeps what was ignored. A new shoot starts over.
    result = page.evaluate("""() => {
        const advisor = createAdvisor();
        follow([[{tilt: 5}, 60]], advisor);
        advisor.clear();
        const kept = follow([[{tilt: 5}, 3]], advisor, 70000);
        advisor.restart();
        return [kept, follow([[{tilt: 5}, 3]], advisor, 80000)];
    }""")
    assert result == [[None, "resting"], [None, "tilt"]], result
    # A practice about light leaves out everything else.
    assert follow([{**everything, "lightOnly": True}, 3]) == [None, "dark"]


def check_text(browser, url):
    """Every line fits on one line of a 390px phone screen, in both languages."""
    for language in ("ja", "en"):
        page = browser.new_page(**PHONE)
        page.add_init_script(canvas_camera(300, 400, "drawing.fillStyle = '#777'; drawing.fillRect(0, 0, 300, 400);"))
        page.goto(f"{url}?lang={language}#camera")
        start_camera(page)
        wrapped = page.evaluate("""async () => {
            clearInterval(lightTimer);
            await document.fonts.ready;
            const line = parseFloat(getComputedStyle(advice).lineHeight);
            return Object.values(suggestions).flatMap(({live, fixed}) => [live, fixed]).filter((text) => {
                setGuidance(text);
                return advice.getBoundingClientRect().height > line * 1.5;
            });
        }""")
        assert not wrapped, (language, wrapped)
        page.close()


def check_camera(browser, url):
    """The level and the video reach the advice, and the note after the capture says the same."""
    page = browser.new_page(**PHONE)
    errors = record_errors(page)
    page.add_init_script(canvas_camera(300, 400, """
        const shift = window.shaking ? 28 * (Math.random() - 0.5) : 0;
        drawing.fillStyle = "#777";
        drawing.fillRect(0, 0, 300, 400);
        for (let blob = 0; blob < 60; blob += 1) {
            drawing.fillStyle = `hsl(${blob * 47} 40% ${30 + blob * 29 % 45}%)`;
            drawing.beginPath();
            drawing.arc(blob * 83 % 320 - 10 + shift, blob * 131 % 420 - 10 + shift / 2, 22, 0, 7);
            drawing.fill();
        }
    """))
    page.goto(url)
    open_camera(page)
    set_camera_option(page, "自動検出", False)
    set_camera_option(page, "水準器", True)
    start_camera(page)
    advice = page.locator("#camera-advice")
    expect(advice).to_contain_text("シャッターを押せます")

    def hold(gamma):
        page.evaluate("""(gamma) => window.dispatchEvent(
            new DeviceOrientationEvent("deviceorientation", {beta: 80, gamma}))""", gamma)

    hold(30)
    expect(advice).to_contain_text("少し傾いています")
    page.wait_for_timeout(1100)
    hold(0)
    expect(advice).to_have_text("水平になりました")
    expect(advice).to_contain_text("シャッターを押せます")
    page.evaluate("window.shaking = true")
    expect(advice).to_contain_text("脇を締めましょう", timeout=8000)
    # Hold the closer look at the photo, which replaces this note once it finds the photo sharp.
    page.evaluate("""() => {
        const {check} = photoCheck;
        photoCheck.check = (...photo) => { window.lookCloser = () => check(...photo); };
    }""")
    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#shot-note")).to_contain_text("カメラが揺れていました")
    page.evaluate("lookCloser()")
    expect(page.locator("#shot-note")).to_contain_text("気になる点は見つかりませんでした")
    assert not errors, errors
    page.close()


def check_comparison(browser, url):
    """The camera asks for a closer look only when a suggestion may need it, and waits for the answer."""
    page = browser.new_page(**PHONE)
    errors = record_errors(page)
    page.add_init_script(canvas_camera(300, 400, """
        drawing.fillStyle = "#c8c8c8";
        drawing.fillRect(0, 0, 300, 400);
        drawing.fillStyle = window.shaded ? "#101010" : "#c08a5a";
        drawing.fillRect(105, 100, 90, 200);
    """) + """
        window.compared = [];
        window.testSides = undefined;
    """ + simulated_detector("""{
        frame: () => ({subjects: [{left: 0.35, top: 0.25, width: 0.3, height: 0.5, kind: "person", confidence: 0.9}]}),
        compare: ({subject}) => {
            window.compared.push({at: performance.now(), kind: subject.kind});
            return window.testSides;
        },
    }"""))
    page.goto(url)
    open_camera(page)
    start_camera(page)
    advice = page.locator("#camera-advice")
    page.wait_for_timeout(2500)
    assert page.evaluate("compared.length") == 0, "A lit subject that stands out needs no closer look"
    page.evaluate("window.shaded = true")
    page.wait_for_timeout(4500)
    assert page.evaluate("compared.length") >= 2, "A dark subject needs a closer look now and then"
    expect(advice).not_to_contain_text("影の中")
    page.evaluate("(sides) => { window.testSides = sides; }", DARK_OUTLINE)
    expect(advice).to_contain_text("主役が影の中です", timeout=8000)
    times = page.evaluate("compared.map(({at}) => at)")
    assert all(later - earlier >= 1500 for earlier, later in zip(times, times[1:])), times

    # On a slow phone, where one look for subjects ends as the next is due, comparisons still get their turn,
    # and the subject keeps its frame meanwhile.
    page.evaluate("""() => {
        window.detectorDelay = 850;
        window.compared = [];
        window.lostFrame = 0;
    }""")
    page.wait_for_timeout(2500)
    page.evaluate("""() => {
        const frame = document.querySelector("#subject-frame");
        new MutationObserver(() => { window.lostFrame += Number(frame.hidden); }).observe(frame, {attributeFilter: ["hidden"]});
    }""")
    page.wait_for_timeout(6000)
    assert page.evaluate("compared.length") >= 2, "Looking for subjects must not hold up every comparison"
    assert page.evaluate("lostFrame") == 0, "Comparing must not hide the subject's frame"
    assert not errors, errors
    page.close()


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = browser.new_page()
        errors = record_errors(page)
        assert page.goto(args.url).ok
        page.evaluate(HELPERS)
        check_conditions(page)
        check_measurements(page)
        check_sides(page)
        check_shake(page)
        check_choice(page)
        assert not errors, errors
        page.close()
        check_text(browser, args.url)
        check_camera(browser, args.url)
        check_comparison(browser, args.url)
    print("Passed: conditions of every suggestion, choosing one, confirming, pausing ignored ones, and one-line text.")


if __name__ == "__main__":
    main()
