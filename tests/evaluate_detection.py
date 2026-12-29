"""Score the real detector and the framing advice against the labelled evaluation photos.

This reports numbers and never fails on a low score. Start serve.py first.
"""
import argparse
import base64
from collections import Counter, defaultdict
import json
from pathlib import Path
from statistics import median

from PIL import Image

from browser_support import open_browser

PHOTOS = Path(__file__).with_name("fixtures") / "evaluation"
INPUT_SIZE = 416
# Labels say what is in the photo. The app names food and tableware separately.
DETECTED_KINDS = ("person", "food", "dish", "phone", "animal", "drink", "plush", "plant", "vehicle", "goods")
SILENT_CUES = {"uncertain", "guide", "framed"}


def overlap(first, second):
    left, top = max(first[0], second[0]), max(first[1], second[1])
    right, bottom = min(first[2], second[2]), min(first[3], second[3])
    shared = max(0, right - left) * max(0, bottom - top)
    area = lambda box: (box[2] - box[0]) * (box[3] - box[1])
    return shared / (area(first) + area(second) - shared)


def edges(subject):
    return [subject["left"], subject["top"],
            subject["left"] + subject["width"], subject["top"] + subject["height"]]


def start_detector(page):
    ready = page.evaluate("""() => {
        window.evaluationWorker = new Worker("detector-worker.js", {type: "module"});
        window.askDetector = (message, transfer = []) => new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("Detector did not respond")), 45000);
            evaluationWorker.onmessage = ({data}) => { clearTimeout(timeout); resolve(data); };
            evaluationWorker.onerror = () => { clearTimeout(timeout); reject(new Error("Detector failed")); };
            evaluationWorker.postMessage(message, transfer);
        });
        return askDetector({type: "init"});
    }""")
    assert ready == {"type": "ready"}, ready
    # The outline model loads after the first frame without a known kind.
    outlines = page.evaluate("""async () => {
        for (let frame = 0; frame < 60; frame += 1) {
            const {buffer} = new Uint8ClampedArray(416 * 416 * 4).fill(128);
            const content = {x: 0, y: 0, width: 416, height: 416};
            const {outline} = await askDetector({type: "frame", buffer, content, outline: {clear: true}}, [buffer]);
            if (outline !== undefined) return true;
        }
        return false;
    }""")
    assert outlines, "The outline model did not load"


def detect(page, folder, label):
    """Send one photo the way the camera sends a frame, and ask the app which subject and advice it picks."""
    with Image.open(folder / label["file"]) as source:
        photo = source.convert("RGBA")
    photo.thumbnail((INPUT_SIZE, INPUT_SIZE))
    x, y = (INPUT_SIZE - photo.width) // 2, (INPUT_SIZE - photo.height) // 2
    frame = Image.new("RGBA", (INPUT_SIZE, INPUT_SIZE), (0, 0, 0, 255))
    frame.paste(photo, (x, y))
    result = page.evaluate("""async ({data, content, box, kind, people}) => {
        const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
        const sentAt = performance.now();
        const answer = await askDetector({type: "frame", buffer, content, outline: {clear: true}}, [buffer]);
        const elapsed = performance.now() - sentAt;
        if (answer.type !== "result") return answer;
        const {outline} = answer;
        const main = withCompany(mainSubject(answer.subjects, "auto"), answer.subjects) ?? (outline && {...outline, kind: "main"});
        const labelled = box && {left: box[0], top: box[1], width: box[2] - box[0], height: box[3] - box[1], kind, people};
        // Only the frame's position counts here, so the photo's light, background and faces are left out.
        const positionCue = (subject) => {
            if (!subject) return "uncertain";
            const scene = {genre: "auto", subject, faces: []};
            const position = ([, {aim}]) => aim === "frame";
            const [best] = Object.entries(suggestions).filter(position)
                .map(([name, {when, effect}]) => ({name, score: when(scene, false) * effect}))
                .filter(({score}) => score > 0).sort((first, second) => second.score - first.score);
            return best?.name ?? "framed";
        };
        return {...answer, elapsed, main, cue: positionCue(main), expected: positionCue(labelled)};
    }""", {
        "data": base64.b64encode(frame.tobytes()).decode("ascii"),
        "content": {"x": x, "y": y, "width": photo.width, "height": photo.height},
        "box": label["box"], "kind": label["main"],
        "people": 2 if label["group"] == "people" else 1,
    })
    assert result["type"] == "result", (label["file"], result)
    return result


def score(label, result):
    """Compare one result with its label. `present` lists every kind that may be reported."""
    named = label["main"] in DETECTED_KINDS
    matches = lambda subject: subject["kind"] in (label["main"], "main") and overlap(edges(subject), label["box"]) >= 0.5
    # The right advice is what the app's own rule says about the labelled frame.
    expected = result["expected"] if named else "uncertain"
    # The app puts a group together from the people it found.
    candidates = [result["main"]] if label["group"] == "people" else result["subjects"]
    if result["cue"] not in SILENT_CUES:
        right = matches(result["main"]) if named else False
        advice = "right" if right and result["cue"] == expected else "wrong"
    else:
        advice = "silent" if expected in SILENT_CUES else "missed"
    return {
        "found": any(map(matches, filter(None, candidates))) if named else None,
        # The app put its frame around the main subject, whatever it calls it.
        "framed": bool(result["main"]) and overlap(edges(result["main"]), label["box"]) >= 0.5 if named else None,
        # A subject of the kind "main" has no name, so it cannot have a wrong one.
        "wrong": sorted({subject["kind"] for subject in result["subjects"]} - {*label["present"], "main"}),
        "advice": advice,
        "expected": expected,
    }


def print_report(labels, results):
    groups = defaultdict(list)
    for label in labels:
        groups[label["group"]].append((label, results[label["file"]]["score"]))
    print(f"{'group':<12}{'photos':>7}{'found':>9}{'framed':>9}{'wrong kind':>12}  advice")
    for group, rows in groups.items():
        expected = [outcome["found"] for _, outcome in rows if outcome["found"] is not None]
        found = f"{sum(expected)}/{len(expected)}" if expected else "-"
        framed = f"{sum(bool(outcome['framed']) for _, outcome in rows)}/{len(expected)}" if expected else "-"
        wrong = sum(bool(outcome["wrong"]) for _, outcome in rows)
        advice = Counter(outcome["advice"] for _, outcome in rows)
        print(f"{group:<12}{len(rows):>7}{found:>9}{framed:>9}{wrong:>12}  "
              + ", ".join(f"{name} {advice[name]}" for name in ("right", "wrong", "missed", "silent") if advice[name]))
    outcomes = [result["score"] for result in results.values()]
    expected = [outcome["found"] for outcome in outcomes if outcome["found"] is not None]
    kinds = Counter(kind for outcome in outcomes for kind in outcome["wrong"])
    advice = Counter(outcome["advice"] for outcome in outcomes)
    print(f"\nFound {sum(expected)} of {len(expected)} main subjects the app can name.")
    print(f"Put the frame around {sum(bool(outcome['framed']) for outcome in outcomes)} of them.")
    print(f"Photos with a wrong kind: {sum(bool(outcome['wrong']) for outcome in outcomes)} of {len(outcomes)}"
          f" ({', '.join(f'{kind} {count}' for kind, count in kinds.most_common()) or 'none'}).")
    print(f"Advice: {advice['right']} right, {advice['wrong']} wrong, {advice['missed']} missed, {advice['silent']} silent.")
    print(f"Median detection time: {median(result['elapsed'] for result in results.values()):.0f} ms.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    parser.add_argument("--photos", type=Path, default=PHOTOS, help="another folder with photos and labels.json")
    parser.add_argument("--set", choices=("tune", "check", "all"), default="all", dest="chosen",
                        help="tune: photos for choosing thresholds. check: photos kept for the final comparison.")
    parser.add_argument("--details", action="store_true", help="also list each photo with a miss or a wrong kind")
    parser.add_argument("--json", type=Path, help="write every detection to this file")
    args = parser.parse_args()
    labels = [label for label in json.loads((args.photos / "labels.json").read_text())
              if args.chosen in ("all", label["set"])]
    with open_browser() as browser:
        page = browser.new_page()
        page.goto(args.url)
        start_detector(page)
        results = {}
        for label in labels:
            result = detect(page, args.photos, label)
            results[label["file"]] = {**result, "score": score(label, result)}
    print_report(labels, results)
    if args.details:
        print()
        for label in labels:
            result = results[label["file"]]
            outcome = result["score"]
            if outcome["found"] is False or outcome["wrong"] or outcome["advice"] in ("wrong", "missed"):
                seen = ", ".join(f"{s['kind']} {s['confidence']:.2f}" for s in result["subjects"]) or "nothing"
                print(f"{label['file']}: main {label['main']}, saw {seen}; cue {result['cue']}, "
                      f"expected {outcome['expected']}")
    if args.json:
        args.json.write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
