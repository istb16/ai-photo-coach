"use strict";

// The suggestions that need the saved photo, and which of the camera's own suggestions still apply to one.

// Things on a table are often photographed at an angle, so their lines say nothing about the horizon.
const tabletopKinds = ["food", "dish", "drink", "phone", "goods", "plush", "main"];
const wholePhoto = { left: 0, top: 0, width: 1, height: 1 };

// Move a frame or a face from shares of the photo to shares of one area of it.
function withinArea(item, area) {
  const place = ({ x, y }) => ({ x: (x - area.left) / area.width, y: (y - area.top) / area.height });
  const { x: left, y: top } = place({ x: item.left, y: item.top });
  const moved = { ...item, left, top, width: item.width / area.width, height: item.height / area.height };
  if (item.points) moved.points = item.points.map(place);
  return moved;
}

function fromArea(item, area) {
  return withinArea(item, {
    left: -area.left / area.width, top: -area.top / area.height, width: 1 / area.width, height: 1 / area.height,
  });
}

// The part of a frame that is inside the picture.
function visiblePart({ left, top, width, height }) {
  const right = Math.min(1, left + width);
  const bottom = Math.min(1, top + height);
  return { left: Math.max(0, left), top: Math.max(0, top), width: right - Math.max(0, left), height: bottom - Math.max(0, top) };
}

// Losing a sliver of the subject is not worth a suggestion.
function isCutOff(item) {
  const { width, height } = visiblePart(item);
  return width < item.width * 0.95 || height < item.height * 0.95;
}

// Someone or something passing by: much smaller than the subject, and leaving the picture at one side.
function strayAtEdge({ main, subjects }) {
  if (!main || !["person", "animal"].includes(main.kind)) return null;
  return subjects.find((other) => {
    if (other === main || !["person", "vehicle"].includes(other.kind)) return false;
    const { left, width, height } = visiblePart(other);
    const atSide = left < 0.01 || left + width > 0.99;
    const apart = other.left > main.left + main.width || other.left + other.width < main.left;
    return atSide && apart && width > 0.02 && width < 0.2 && height < main.height * 0.8;
  }) ?? null;
}

function rangeOf({ left, top, width, height }) {
  return { left: Math.max(0, left), top: Math.max(0, top), right: Math.min(1, left + width), bottom: Math.min(1, top + height) };
}

// Suggestions that need the saved photo. They replace the live ones of the same name.
//
//   when(photo)  Like `when` in camera-suggestions.js: 0 is fine, null cannot tell.
//   help         Like `help` in camera-suggestions.js, for suggestions that can take a retake.
//   fix(photo)   What to change to improve this same photo, or null when it takes a retake.
const photoSuggestions = {
  outsideFrame: {
    aim: "frame", effect: 2.2,
    // The photo has all of the subject, and only the chosen format cuts it.
    when: ({ whole, scene }) => !whole.main || Math.min(...Object.values(edgeSpace(whole.main))) < 0.01
      ? null : Number(isCutOff(scene.subject)),
    fix({ whole, size, ratio }) {
      const positions = positionShowing(rangeOf(whole.main), size.width, size.height, ratio);
      return positions
        ? { tool: "framing", label: t("枠をずらす"), change: { fit: "cover", position: (positions[0] + positions[1]) * 50 } }
        : { tool: "framing", label: t("全体を残す"), change: { fit: "contain" } };
    },
    text: ({ whole, size, ratio }) => positionShowing(rangeOf(whole.main), size.width, size.height, ratio)
      ? bilingual("主役の一部が枠の外にあります。枠をずらすと入ります。", "Part of your subject is outside the frame. Moving the frame brings it in.")
      : bilingual("主役の一部が枠の外にあります。余白を足すと全体が入ります。", "Part of your subject is outside the frame. Adding a margin shows all of it."),
    fixed: bilingual("枠に収まりました", "It fits in the frame"),
  },
  shake: {
    aim: "sharpness", effect: 1.9, help: "steady",
    when({ whole }) {
      const { sharpest, streaks, blur } = whole;
      const streaked = streaks === null || streaks >= 1 ? 0 : certainty(1 - streaks, 0, 0.3);
      const blurred = blur === null ? 0 : certainty(blur, 0, 3);
      if (sharpest === null) return Math.max(streaked, blurred) || null;
      return Math.max(streaked, blurred, certainty(0.5 - sharpest, 0.05, 0.25));
    },
    text: ({ whole }) => whole.streaks !== null && whole.streaks < 1
      ? bilingual("カメラが動いて、全体がぶれています。撮り直すなら、脇を締めて、スマホを動かさずに撮りましょう。",
        "The camera moved and the whole photo is blurred. To retake, tuck in your elbows and keep the phone still.")
      : bilingual("全体がぼけているか、ぶれています。撮り直すなら、脇を締めて、主役がはっきり見えてから撮りましょう。",
        "The whole photo looks blurry. To retake, tuck in your elbows and wait until your subject looks sharp."),
    fixed: bilingual("はっきり写りました", "The photo is sharp now"),
  },
  focus: {
    aim: "sharpness", effect: 1.8, help: "focus",
    when({ whole }) {
      const { sharpest, subjectSharpest } = whole;
      if (sharpest === null || subjectSharpest === null) return null;
      return subjectSharpest < 0.5 && sharpest - subjectSharpest > 0.2 ? 0.9 : 0;
    },
    text: () => bilingual("主役より、ほかの場所にピントが合っています。撮り直すなら、主役がはっきり見えてから撮りましょう。",
      "The focus is not on your subject. To retake, wait until your subject looks sharp."),
    fixed: bilingual("主役がはっきり写りました", "Your subject is sharp now"),
  },
  tilt: {
    aim: "level", effect: 1,
    when({ lean }) {
      if (lean === null || Math.abs(lean) > 10) return null;
      return certainty(Math.abs(lean), 2, 6);
    },
    fix: ({ lean, angle }) => ({
      tool: "level", label: t("水平を直す"), change: { angle: clamp(Math.round((angle - lean) * 10) / 10, -15, 15) },
    }),
    text: () => bilingual("少し傾いています。水平に直せます。", "The photo is slightly tilted. You can level it."),
    fixed: bilingual("水平になりました", "It's level now"),
  },
  dark: {
    aim: "light", effect: 1,
    when({ scene, whole }) {
      if (scene.exposureChanged) return null;
      const { mean } = scene.light;
      if (mean >= 62) return 0;
      // Night skies, lamps, fires and silhouettes need the dark around them.
      const { comparison } = scene;
      if (!whole.main || !comparison || comparison.around > comparison.highlights + 20) return null;
      return whole.brightest > 150 || mean < 12 ? null : certainty(62 - mean, 0.1, 30);
    },
    fix: ({ scene }) => ({
      tool: "brightness", label: t("明るくする"),
      change: { brightness: clamp(Math.round((90 - scene.light.mean) / (255 - scene.light.mean) * 100), 5, 30) },
    }),
    text: () => bilingual("暗めに写っています。少し明るくできます。", "The photo is a bit dark. You can brighten it a little."),
    fixed: bilingual("明るくなりました", "It's brighter now"),
  },
  stray: {
    aim: "background", effect: 0.7, help: "background",
    when: ({ scene, stray }) => !scene.subject ? null : stray ? 0.8 : 0,
    fix({ whole, stray, size, ratio, view }) {
      if (view === wholePhoto) return null;
      // Move the frame only as far as needed, and only while all of the subject stays in it.
      const positions = positionShowing(rangeOf(whole.main), size.width, size.height, ratio);
      const { left, width } = fromArea(stray, view);
      const free = 1 - view.width;
      if (!positions || free <= 0) return null;
      const start = stray.left < 0.5 ? left + width + 0.005 : left - view.width - 0.005;
      const position = start / free;
      return position < positions[0] || position > positions[1] ? null
        : { tool: "framing", label: t("枠をずらす"), change: { fit: "cover", position: position * 100 } };
    },
    text: (photo) => photoSuggestions.stray.fix(photo)
      ? bilingual("端に別のものが写っています。枠をずらすと外せます。", "Something else shows at the edge. Moving the frame leaves it out.")
      : bilingual("端に別のものが写っています。撮り直すなら、枠に入らない向きを試しましょう。",
        "Something else shows at the edge. To retake, try an angle that leaves it out."),
    fixed: bilingual("端がすっきりしました", "The edges are clear now"),
  },
};

// Looks that a finished photo often has on purpose. The camera's own guidance still applies to a photo it guided.
function isDeliberate(name, { subject, light }, { guided }) {
  // Products and small things are often shown on plain white.
  if (["bright", "backlit"].includes(name)) return light.clipped?.share > 0.3;
  if (guided) return false;
  // A dark figure against the light is often a silhouette on purpose.
  if (["left", "right", "up", "down", "closer", "headWide", "shade"].includes(name)) return true;
  // The same goes for a group, unless exactly one end is cut.
  if (name === "groupEdge") return Boolean(subject) && !isGroupAtSide(subject, 0.01);
  // A close picture is cut on several sides, and a near miss is no mistake once the photo is taken.
  return name === "edge" && Boolean(subject) && Object.values(edgeSpace(subject)).filter((space) => space < 0.01).length !== 1;
}
