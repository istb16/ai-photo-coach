"use strict";

// Every suggestion the camera can make. To add one, add an entry here; nothing else needs to know about it.
//
//   when(scene, showing)  How sure the camera is, from 0 to 1. 0 means there is nothing to improve and
//                         null means it cannot tell. `showing` relaxes the limit for the suggestion on
//                         screen, so it does not flicker around the limit.
//   effect                How much following it helps. The camera shows the one with the highest
//                         certainty × effect. Cut-off subjects are above 1, so they always come first.
//   aim                   Suggestions with the same aim must all be settled before one counts as fixed.
//   help                  The section of the advice guide (guides/advice-ja.html) that shows how to follow it.
//   live, after, fixed    The text while framing, for the photo just taken, and once it is fixed.
//                         `live` and `fixed` fit on one line of a phone screen.

// 0 below the limit, then from 0.7 up to 1 as the value gets close to `clear`.
function certainty(value, limit, clear) {
  return value < limit ? 0 : 0.7 + 0.3 * clamp((value - limit) / (clear - limit), 0, 1);
}

// Moving the camera toward the subject shifts the subject toward its place in the preview.
function sidewaysShift({ subject, preset }, direction, showing) {
  if (!subject || (preset && preset.x === undefined)) return null;
  if (direction > 0 ? subject.company?.left : subject.company?.right) return null;
  const shift = subject.left + subject.width / 2 - (preset?.x ?? 0.5);
  if (!preset && kindsWithRoomAhead.includes(subject.kind)) return certainty(shift * direction, showing ? 0.17 : 0.22, 0.4);
  return certainty(shift * direction, showing ? 0.07 : 0.12, 0.3);
}

function uprightShift({ subject, preset }, direction, showing) {
  if (!subject || preset) return null;
  if (direction > 0 ? subject.company?.above : subject.company?.below) return null;
  return certainty((subject.top + subject.height / 2 - 0.5) * direction, showing ? 0.1 : 0.15, 0.35);
}

// Space between the subject's frame and each edge of the photo.
function edgeSpace({ left, top, width, height }) {
  return { left, top, right: 1 - left - width, bottom: 1 - top - height };
}

function eyeShift(scene, direction, showing) {
  const distance = eyeDistance(scene);
  return distance === null ? null : certainty(distance * direction, showing ? 0.05 : 0.08, 0.25);
}

function gazeRoom(scene, side) {
  const { genre, intent, faces } = scene;
  const chosen = genre === "person" && intent === "gaze";
  if (!isAlone(scene) || !(chosen ? !isCloseUp(faces[0]) : !intent && isPortrait(faces))) return null;
  const space = gazeSpace(faces[0]);
  if (!space) return null;
  // Without the matching composition, only point out a face that nearly touches the edge ahead of it.
  const [smallest, difference] = chosen ? [1, 0.08] : [0.15, 0.3];
  return space.side === side && space.front < smallest && space.behind - space.front >= difference ? 0.9 : 0;
}

// The frame alone cannot tell a subject from the background inside it, so these three suggestions also compare both
// sides of the subject's outline. That takes the outline model, which only runs when a quick look at the frame says
// that a suggestion is possible. `sides` has the result, undefined until it is known. It is null when the model cannot
// run on this device, which leaves the frame to decide.
// docs/verification/live-composition.md has the measurements behind the limits.
const quickLook = {
  // A face, once found, shows the light better than the outline does. Food and things may simply be dark, so only
  // judge people. Without the head in the picture, there may be nothing but dark clothes.
  shade({ subject, faces, comparison, exposureChanged }) {
    if (faces.length || subject?.kind !== "person" || !comparison || exposureChanged || subject.top < 0.02) return null;
    return shadedFrame(comparison, true) > 0 || (comparison.darkest < 34 && comparison.around - comparison.darkest > 35);
  },
  blend({ subject, comparison, light }) {
    // The frame around several people also holds the background between them. The outline model only finds what
    // stands out, and colors are hard to tell apart in the dark.
    if (!subject || subject.people > 1 || !comparison || subject.kind === "main" || light.mean < 70) return null;
    return alikeFrame(comparison, true) || (canHide.includes(subject.kind) && comparison.colorsAround >= 0.4);
  },
  clutter({ subject, comparison, genre }) {
    if (!comparison || genre === "landscape") return null;
    // The rest of the meal surrounds a detected dish, and leaves surround most things without a known kind, such as flowers.
    if (["food", "dish"].includes(subject?.kind) || (genre === "auto" && subject?.kind === "main")) return null;
    return comparison.variety >= 0.11 && comparison.detail >= 0.34;
  },
};
const canHide = ["person", "animal"];

function needsOutline(scene) {
  return Object.values(quickLook).some((mayApply) => mayApply(scene));
}

function shadedFrame({ lightest, around }, showing) {
  if (lightest === null || lightest >= (showing ? 52 : 40)) return 0;
  return certainty(around - lightest, showing ? 35 : 45, 110);
}

// Similar averages are not enough: a red and white boat on gray water would count.
function alikeFrame({ colorGap, colorsAround, colorsInside }, showing) {
  const slack = showing ? 0.1 : 0;
  return colorGap < (showing ? 24 : 18) && colorsAround >= 0.8 - slack && colorsInside >= 0.75 - slack;
}

// A person or an animal in the colors of what is around it. Similar colors alone are not enough: one with a clear
// outline or with both bright and dark parts is easy to see, and an uneven background has the colors of nearly anything.
function hidesInBackground({ edgeGap, alikeInside, alikeAround, unclear, unevenInside, unevenAround }, showing) {
  const slack = showing ? 0.1 : 0;
  return edgeGap < (showing ? 24 : 21) && alikeInside > 0.65 - slack && alikeAround > 0.5 - slack
    && unclear > (showing ? 0.15 : 0.2) && unevenInside < (showing ? 19 : 16) && unevenAround < (showing ? 20 : 17);
}

const suggestions = {
  edge: {
    aim: "frame", effect: 2, icon: "wider", help: "edge",
    when({ subject, faces, genre, intent, preset }, showing) {
      // For several people, groupEdge looks at both ends.
      if (!subject || subject.people > 1 || (!preset && isPortrait(faces)) || intent === "detail" || (genre === "person" && intent !== "full")) return null;
      const space = edgeSpace(subject);
      // A portrait from the waist up reaches the bottom on purpose.
      if (!preset && subject.kind === "person") delete space.bottom;
      const limit = showing ? 0.06 : 0.04;
      // Hands, or people held close together, fill the picture on purpose.
      if (!preset && subject.kind === "person" && Math.max(space.left, space.right) < limit) return 0;
      return Math.min(...Object.values(space)) < limit ? 1 : 0;
    },
    live: bilingual("枠の端にあります。少し引きましょう", "Close to the edge. Step back a little"),
    after: bilingual("主役が枠の端にあります。全体を残すなら、少し引いて撮り直しましょう。",
      "Your subject touches the edge of the frame. To show all of it, step back a little and retake."),
    fixed: bilingual("枠に収まりました", "It fits in the frame"),
  },
  fullEdge: {
    aim: "frame", effect: 2.1, icon: "wider", help: "full",
    // A person's frame shows how close it is to the edges, without locating eyes, head or feet.
    when({ subject, genre, intent }, showing) {
      if (!subject || genre !== "person" || intent !== "full") return null;
      const { top, bottom } = edgeSpace(subject);
      return Math.min(top, bottom) < (showing ? 0.08 : 0.06) ? 1 : 0;
    },
    live: bilingual("頭上と足元が入るよう引きましょう", "Step back to fit head and feet"),
    after: bilingual("頭上か足元の余白が少なめです。撮り直すなら、少し引きましょう。",
      "There is little space above the head or below the feet. To retake, step back a little."),
    fixed: bilingual("全身が入りました", "Head and feet are in"),
  },
  headTight: {
    aim: "frame", effect: 2.05, icon: "up", help: "headroom",
    when({ faces }, showing) {
      if (!faces.length || faces.some(isCloseUp)) return null;
      return Math.min(...faces.map(headTop)) < (showing ? 0.02 : 0) ? 1 : 0;
    },
    live: bilingual("頭上が狭めです。少し上へ向けましょう", "Tight above the head. Tilt up a little"),
    after: bilingual("頭上の余白が少なめです。撮り直すなら、カメラを少し上へ向けましょう。",
      "There is little space above the head. To retake, tilt the camera up a little."),
    fixed: bilingual("頭が収まりました", "The head fits now"),
  },
  groupEdge: {
    aim: "frame", effect: 2, icon: "wider", help: "group",
    when({ subject, faces, preset, intent }, showing) {
      if (faces.length > 1 && isGroupCutOff(faces)) return 1;
      // Faces show best how much room there is. Without all of them, use the frame around everyone,
      // unless the person chose a picture that cuts the body.
      const people = subject?.people ?? 0;
      if (people > faces.length && people > 1 && !isPortrait(faces) && (!preset || intent === "full")) {
        return Number(isGroupAtSide(subject, showing ? 0.06 : 0.04));
      }
      return faces.length < 2 ? null : 0;
    },
    live: bilingual("端の人が切れそうです。少し引きましょう", "Someone is near the edge. Step back"),
    after: bilingual("端の人が枠の端に近めです。撮り直すなら、少し引きましょう。",
      "Someone is close to the edge. To retake, step back a little."),
    fixed: bilingual("端の人も収まりました", "Everyone fits now"),
  },
  groupGap: {
    aim: "frame", effect: 0.8, icon: "move", help: "group",
    when: ({ faces }) => faces.length < 3 || !isPosing(faces) ? null : hasGroupGap(faces) ? 0.9 : 0,
    live: bilingual("端の人に少し寄ってもらいましょう", "Ask the one at the end to move in"),
    after: bilingual("端の人が少し離れています。撮り直すなら、少し寄ってもらいましょう。",
      "The person at the end is a little apart. To retake, ask them to move closer."),
    fixed: bilingual("間隔がそろいました", "Everyone is close together"),
  },
  gazeRight: {
    aim: "frame", effect: 0.85, icon: "right", help: "gaze",
    when: (scene) => gazeRoom(scene, "right"),
    live: bilingual("顔の向く側を広く。少し右に向けましょう", "Leave room in front. Turn right"),
    after: bilingual("顔の向く側の余白が少なめです。撮り直すなら、カメラを少し右へ向けましょう。",
      "There is little space ahead of the face. To retake, turn the camera a little to the right."),
    fixed: bilingual("顔の向く側が広がりました", "There is room ahead of the face"),
  },
  gazeLeft: {
    aim: "frame", effect: 0.85, icon: "left", help: "gaze",
    when: (scene) => gazeRoom(scene, "left"),
    live: bilingual("顔の向く側を広く。少し左に向けましょう", "Leave room in front. Turn left"),
    after: bilingual("顔の向く側の余白が少なめです。撮り直すなら、カメラを少し左へ向けましょう。",
      "There is little space ahead of the face. To retake, turn the camera a little to the left."),
    fixed: bilingual("顔の向く側が広がりました", "There is room ahead of the face"),
  },
  eyesLow: {
    aim: "frame", effect: 0.75, icon: "down", help: "eyes",
    when: (scene, showing) => eyeShift(scene, 1, showing),
    live: bilingual("目元を上の線へ。少し下に向けましょう", "Eyes to the upper line. Tilt down a bit"),
    after: bilingual("目元が上の線より下にあります。撮り直すなら、カメラを少し下へ向けましょう。",
      "The eyes are below the upper line. To retake, tilt the camera down a little."),
    fixed: bilingual("目元が線に合いました", "The eyes are on the line"),
  },
  eyesHigh: {
    aim: "frame", effect: 0.75, icon: "up", help: "eyes",
    when: (scene, showing) => eyeShift(scene, -1, showing),
    live: bilingual("目元を上の線へ。少し上に向けましょう", "Eyes to the upper line. Tilt up a bit"),
    after: bilingual("目元が上の線より上にあります。撮り直すなら、カメラを少し上へ向けましょう。",
      "The eyes are above the upper line. To retake, tilt the camera up a little."),
    fixed: bilingual("目元が線に合いました", "The eyes are on the line"),
  },
  headWide: {
    aim: "frame", effect: 0.75, icon: "down", help: "headroom",
    when(scene, showing) {
      const { faces, subject, genre, intent } = scene;
      if (!isAlone(scene)) return null;
      const above = headTop(faces[0]);
      const slack = showing ? 0.04 : 0;
      if (genre === "person" && intent === "full") {
        const below = subject ? 1 - subject.top - subject.height : 1;
        return below < above / 2 ? certainty(above, 0.32 - slack, 0.6) : 0;
      }
      return !intent && isPortrait(faces) ? certainty(above, 0.4 - slack, 0.6) : null;
    },
    live: bilingual("頭上が広めです。少し下へ向けましょう", "Lots of space above. Tilt down a little"),
    after: bilingual("頭上の余白が広めです。撮り直すなら、カメラを少し下へ向けましょう。",
      "There is a lot of space above the head. To retake, tilt the camera down a little."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  right: {
    aim: "frame", effect: 0.8, icon: "right", help: "position",
    when: (scene, showing) => sidewaysShift(scene, 1, showing),
    live: bilingual("カメラを少し右に向けましょう", "Turn the camera a little to the right"),
    after: bilingual("主役が右寄りです。撮り直すなら、カメラを少し右へ向けましょう。",
      "Your subject is to the right. To retake, turn the camera a little to the right."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  left: {
    aim: "frame", effect: 0.8, icon: "left", help: "position",
    when: (scene, showing) => sidewaysShift(scene, -1, showing),
    live: bilingual("カメラを少し左に向けましょう", "Turn the camera a little to the left"),
    after: bilingual("主役が左寄りです。撮り直すなら、カメラを少し左へ向けましょう。",
      "Your subject is to the left. To retake, turn the camera a little to the left."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  up: {
    aim: "frame", effect: 0.75, icon: "up", help: "position",
    when: (scene, showing) => uprightShift(scene, -1, showing),
    live: bilingual("カメラを少し上に向けましょう", "Tilt the camera up a little"),
    after: bilingual("主役が上寄りです。撮り直すなら、カメラを少し上へ向けましょう。",
      "Your subject is high in the frame. To retake, tilt the camera up a little."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  down: {
    aim: "frame", effect: 0.75, icon: "down", help: "position",
    when: (scene, showing) => uprightShift(scene, 1, showing),
    live: bilingual("カメラを少し下に向けましょう", "Tilt the camera down a little"),
    after: bilingual("主役が下寄りです。撮り直すなら、カメラを少し下へ向けましょう。",
      "Your subject is low in the frame. To retake, tilt the camera down a little."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  closer: {
    aim: "frame", effect: 0.6, icon: "closer", help: "size",
    // The share of the picture suggests a tighter view, without estimating a physical distance.
    when(scene, showing) {
      const { subject, faces, genre, preset, intent } = scene;
      if (genre === "person" && intent !== "full" && isAlone(scene)) {
        return faces[0].height < (showing ? 0.1 : 0.08) ? 0.9 : 0;
      }
      if (!subject || (preset && intent !== "detail")) return null;
      const slack = showing ? 0.05 : 0;
      return subject.width < 0.27 + slack && subject.height < 0.3 + slack ? 0.9 : 0;
    },
    live: bilingual("もう少し近づいてみましょう", "Try moving a little closer"),
    after: bilingual("主役が小さめです。撮り直すなら、もう少し近づきましょう。",
      "Your subject looks small. To retake, move a little closer."),
    fixed: bilingual("大きく入りました", "It fills more of the frame"),
  },
  dark: {
    aim: "light", effect: 0.9, icon: "sun", help: "dark",
    // Overall brightness is the person's choice once they change it.
    when: ({ light, exposureChanged }, showing) => exposureChanged ? null
      : certainty(-light.mean, showing ? -62 : -54, -25),
    live: bilingual("暗めです。光のある方へ向けましょう", "A bit dark. Turn toward the light"),
    after: bilingual("暗めに写っています。撮り直すなら、光のある方へ向きを変えましょう。",
      "The photo is a bit dark. To retake, turn toward the light."),
    fixed: bilingual("明るくなりました", "It's brighter now"),
  },
  faceDark: {
    aim: "light", effect: 0.9, icon: "sun", help: "backlight",
    when: ({ faces, exposureChanged }) => !faces.length || exposureChanged ? null
      : faces.every(isFaceDark) ? 0.95 : 0,
    live: bilingual("顔が暗めです。光の向きを変えましょう", "The face is dark. Change the angle"),
    after: bilingual("顔が周りより暗めです。撮り直すなら、顔に光が当たる向きを試しましょう。",
      "The face is darker than its surroundings. To retake, try an angle where light falls on it."),
    fixed: bilingual("顔に光が当たりました", "Light falls on the face now"),
  },
  shade: {
    aim: "light", effect: 0.9, icon: "sun", help: "backlight",
    // Even in black clothes, people's skin reflects light when lit.
    when(scene, showing) {
      const possible = quickLook.shade(scene);
      const { comparison, sides } = scene;
      if (!possible) return possible === null || comparison.lightest === null ? null : 0;
      if (sides === undefined) return null;
      const byFrame = shadedFrame(comparison, showing);
      if (!sides || sides.lightest === null) return byFrame;
      // With hardly any light outside it, the outline surrounds a window or a lamp instead of the subject.
      if (sides.lightest >= (showing ? 95 : 80) && sides.around >= 40) return 0;
      const byOutline = sides.lightest < (showing ? 34 : 26)
        ? certainty(sides.around - sides.lightest, showing ? 35 : 45, 110) : 0;
      return Math.max(byFrame, byOutline);
    },
    live: bilingual("主役が影の中です。光の側へ回りましょう", "In the shade. Move to the lit side"),
    after: bilingual("主役が背景より暗めです。撮り直すなら、光の来る側へ回りましょう。",
      "Your subject is darker than the background. To retake, move to the side the light comes from."),
    fixed: bilingual("主役に光が当たりました", "Your subject is in the light"),
  },
  backlit: {
    aim: "light", effect: 0.65, icon: "sun", help: "backlight",
    // Without a known subject, assume that it is near the center.
    when({ subject, faces, light }, showing) {
      if (subject || faces.length) return null;
      if (light.center >= (showing ? 112 : 102)) return 0;
      return certainty(light.surroundings - light.center, showing ? 50 : 62, 130);
    },
    live: bilingual("中央が暗めです。光の向きを変えましょう", "Dark center. Change the light angle"),
    after: bilingual("中央が周りより暗めです。撮り直すなら、主役に光が当たる向きを試しましょう。",
      "The center is darker than the area around it. To retake, try an angle where light falls on your subject."),
    fixed: bilingual("明るさがそろいました", "The light is more even"),
  },
  bright: {
    aim: "light", effect: 0.55, icon: "sun", help: "bright",
    when: ({ light, exposureChanged }, showing) => exposureChanged ? null
      : certainty(light.brightShare, showing ? 0.33 : 0.38, 0.6),
    live: bilingual("明るめです。光源を枠から外しましょう", "Too bright. Keep lights out of frame"),
    after: bilingual("明るい部分が広めです。撮り直すなら、光源を枠から外してみましょう。",
      "Large parts of the photo are bright. To retake, keep the light source out of the frame."),
    fixed: bilingual("まぶしさが減りました", "It's less bright now"),
  },
  blown: {
    aim: "light", effect: 0.5, icon: "sun", help: "bright",
    when({ subject, light }, showing) {
      const { clipped } = light;
      // In a dark scene the light itself is the subject, such as lamps, fireworks or a night view.
      if (light.mean < 85) return null;
      if (!clipped) return 0;
      const middle = { x: clipped.left + clipped.width / 2, y: clipped.top + clipped.height / 2 };
      // A white tabletop or backdrop, or a bright thing chosen as the subject, is not a window or the sky.
      if (middle.y > 0.55 || clipped.share > 0.45) return null;
      if (subject && middle.x > subject.left && middle.x < subject.left + subject.width
        && middle.y > subject.top && middle.y < subject.top + subject.height) return null;
      return certainty(clipped.share, showing ? 0.05 : 0.08, 0.25);
    },
    live: bilingual("空や窓が白飛び。少し枠から外しましょう", "Sky or window too bright. Turn a bit"),
    after: bilingual("空や窓が白く飛んでいます。撮り直すなら、その部分を減らす向きを試しましょう。",
      "The sky or a window has lost its detail. To retake, try an angle that shows less of it."),
    fixed: bilingual("白飛びが減りました", "Less is blown out now"),
  },
  tilt: {
    aim: "level", effect: 0.7, icon: "level", help: "level",
    // A large tilt is a choice. The tilt is known only while the level is on.
    when: ({ tilt }, showing) => tilt === null || Math.abs(tilt) > 12 ? null
      : certainty(Math.abs(tilt), showing ? 1 : 2.5, 7),
    live: bilingual("少し傾いています。水平に構えましょう", "Slightly tilted. Hold the camera level"),
    after: bilingual("少し傾いています。水平は「調整する」でも直せます。",
      "The photo is slightly tilted. You can also level it under Adjust."),
    fixed: bilingual("水平になりました", "It's level now"),
  },
  shake: {
    aim: "steady", effect: 0.7, icon: "move", help: "steady",
    // The shutter stays open longer in the dark, so less movement already blurs the photo.
    when({ shake, light }, showing) {
      if (shake === null) return null;
      const limit = light.mean < 90 ? 0.6 : 0.9;
      return certainty(shake, showing ? limit * 0.6 : limit, limit * 2.5);
    },
    live: bilingual("手ぶれしそうです。脇を締めましょう", "Shaky. Tuck in your elbows"),
    after: bilingual("撮るときにカメラが揺れていました。ぶれていたら、脇を締めて撮り直しましょう。",
      "The camera was moving. If the photo is blurry, tuck in your elbows and retake."),
    fixed: bilingual("安定しました", "It's steady now"),
  },
  blend: {
    aim: "background", effect: 0.55, icon: "move", help: "background",
    when(scene, showing) {
      const possible = quickLook.blend(scene);
      if (!possible) return possible === null ? null : 0;
      const { subject, comparison, sides } = scene;
      if (sides === undefined) return null;
      const byFrame = alikeFrame(comparison, showing);
      if (!sides) return byFrame ? 0.8 : 0;
      if (sides.edgeGap === null) return 0;
      const hidden = canHide.includes(subject.kind) ? hidesInBackground(sides, showing)
        : byFrame && sides.edgeGap < (showing ? 32 : 28);
      return hidden ? 0.8 : 0;
    },
    live: bilingual("背景に紛れています。背景を変えましょう", "It blends in. Try another background"),
    after: bilingual("主役と背景の色が近めです。撮り直すなら、背景を変えるか、背景から離れましょう。",
      "Your subject and the background look alike. To retake, change the background or move away from it."),
    fixed: bilingual("主役が見分けやすくなりました", "Your subject stands out now"),
  },
  clutter: {
    aim: "background", effect: 0.45, icon: "move", help: "background",
    when(scene, showing) {
      const possible = quickLook.clutter(scene);
      if (!possible) return possible === null ? null : 0;
      const { comparison, sides } = scene;
      if (sides === undefined) return null;
      if (!sides) {
        return comparison.variety < (showing ? 0.15 : 0.2) ? 0 : certainty(comparison.detail, showing ? 0.38 : 0.47, 0.65);
      }
      // Something that stands out clearly does well in front of a finely detailed background too.
      if (sides.unclear <= (showing ? 0.35 : 0.5) || comparison.variety < (showing ? 0.11 : 0.15)) return 0;
      return certainty(comparison.detail, showing ? 0.34 : 0.42, 0.65);
    },
    live: bilingual("背景がにぎやかです。角度を変えましょう", "Busy background. Try another angle"),
    after: bilingual("主役の周りがにぎやかです。撮り直すなら、背景がすっきりする角度を試しましょう。",
      "The area around your subject is busy. To retake, try an angle with a simpler background."),
    fixed: bilingual("背景がすっきりしました", "The background is simpler now"),
  },
};

// The front camera faces the person holding it, so turning it to its right means turning it to their left.
// The saved photo is not mirrored, so the note after the capture avoids naming a side.
const centerAgain = bilingual("主役の位置が少しずれています。撮り直すなら、画面を見ながら位置を合わせましょう。",
  "Your subject is a little out of place. To retake, use the preview to line it up.");
const frontSuggestions = {
  gazeRight: suggestions.gazeLeft,
  gazeLeft: suggestions.gazeRight,
  right: { ...suggestions.left, after: centerAgain },
  left: { ...suggestions.right, after: centerAgain },
};

// What to say for a suggestion, for a picture from the back or the front camera.
function suggestionFor(name, front) {
  return (front && frontSuggestions[name]) || suggestions[name];
}

// Even when company keeps a suggestion back, the subject is not in its place yet.
function needsFraming(scene) {
  const alone = { ...scene, subject: scene.subject && { ...scene.subject, company: null } };
  return Object.values(suggestions).some(({ aim, when }) => aim === "frame" && when(alone, false));
}
