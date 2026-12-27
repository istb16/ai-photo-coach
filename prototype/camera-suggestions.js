"use strict";

// Every suggestion the camera can make. To add one, add an entry here; nothing else needs to know about it.
//
//   when(scene, showing)  How sure the camera is, from 0 to 1. 0 means there is nothing to improve and
//                         null means it cannot tell. `showing` relaxes the limit for the suggestion on
//                         screen, so it does not flicker around the limit.
//   effect                How much following it helps. The camera shows the one with the highest
//                         certainty × effect. Cut-off subjects are above 1, so they always come first.
//   aim                   Suggestions with the same aim must all be settled before one counts as fixed.
//   live, after, fixed    The text while framing, for the photo just taken, and once it is fixed.
//                         `live` and `fixed` fit on one line of a phone screen.

// 0 below the limit, then from 0.7 up to 1 as the value gets close to `clear`.
function certainty(value, limit, clear) {
  return value < limit ? 0 : 0.7 + 0.3 * clamp((value - limit) / (clear - limit), 0, 1);
}

// Moving the camera toward the subject shifts the subject toward its place in the preview.
function sidewaysShift({ subject, preset }, direction, showing) {
  if (!subject || (preset && preset.x === undefined)) return null;
  const shift = subject.left + subject.width / 2 - (preset?.x ?? 0.5);
  return certainty(shift * direction, showing ? 0.07 : 0.12, 0.3);
}

function uprightShift({ subject, preset }, direction, showing) {
  if (!subject || preset) return null;
  return certainty((subject.top + subject.height / 2 - 0.5) * direction, showing ? 0.1 : 0.15, 0.35);
}

// Space between the subject's frame and each edge of the photo.
function edgeSpace({ left, top, width, height }) {
  return { left, top, right: 1 - left - width, bottom: 1 - top - height };
}

const suggestions = {
  edge: {
    aim: "frame", effect: 2, icon: "wider",
    when({ subject, genre, intent, preset }, showing) {
      if (!subject || intent === "detail" || (genre === "person" && intent !== "full")) return null;
      const space = edgeSpace(subject);
      // A portrait from the waist up reaches the bottom on purpose.
      if (!preset && subject.kind === "person") delete space.bottom;
      return Math.min(...Object.values(space)) < (showing ? 0.06 : 0.04) ? 1 : 0;
    },
    live: bilingual("枠の端にあります。少し引きましょう", "Close to the edge. Step back a little"),
    after: bilingual("主役が枠の端にあります。全体を残すなら、少し引いて撮り直しましょう。",
      "Your subject touches the edge of the frame. To show all of it, step back a little and retake."),
    fixed: bilingual("枠に収まりました", "It fits in the frame"),
  },
  fullEdge: {
    aim: "frame", effect: 2.1, icon: "wider",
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
  right: {
    aim: "frame", effect: 0.8, icon: "right",
    when: (scene, showing) => sidewaysShift(scene, 1, showing),
    live: bilingual("カメラを少し右に向けましょう", "Turn the camera a little to the right"),
    after: bilingual("主役が右寄りです。撮り直すなら、カメラを少し右へ向けましょう。",
      "Your subject is to the right. To retake, turn the camera a little to the right."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  left: {
    aim: "frame", effect: 0.8, icon: "left",
    when: (scene, showing) => sidewaysShift(scene, -1, showing),
    live: bilingual("カメラを少し左に向けましょう", "Turn the camera a little to the left"),
    after: bilingual("主役が左寄りです。撮り直すなら、カメラを少し左へ向けましょう。",
      "Your subject is to the left. To retake, turn the camera a little to the left."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  up: {
    aim: "frame", effect: 0.75, icon: "up",
    when: (scene, showing) => uprightShift(scene, -1, showing),
    live: bilingual("カメラを少し上に向けましょう", "Tilt the camera up a little"),
    after: bilingual("主役が上寄りです。撮り直すなら、カメラを少し上へ向けましょう。",
      "Your subject is high in the frame. To retake, tilt the camera up a little."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  down: {
    aim: "frame", effect: 0.75, icon: "down",
    when: (scene, showing) => uprightShift(scene, 1, showing),
    live: bilingual("カメラを少し下に向けましょう", "Tilt the camera down a little"),
    after: bilingual("主役が下寄りです。撮り直すなら、カメラを少し下へ向けましょう。",
      "Your subject is low in the frame. To retake, tilt the camera down a little."),
    fixed: bilingual("いい位置に入りました", "It's in place"),
  },
  closer: {
    aim: "frame", effect: 0.6, icon: "closer",
    // The share of the picture suggests a tighter view, without estimating a physical distance.
    when({ subject, preset, intent }, showing) {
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
    aim: "light", effect: 0.9, icon: "sun",
    // Overall brightness is the person's choice once they change it.
    when: ({ light, exposureChanged }, showing) => exposureChanged ? null
      : certainty(-light.mean, showing ? -62 : -54, -25),
    live: bilingual("暗めです。光のある方へ向けましょう", "A bit dark. Turn toward the light"),
    after: bilingual("暗めに写っています。撮り直すなら、光のある方へ向きを変えましょう。",
      "The photo is a bit dark. To retake, turn toward the light."),
    fixed: bilingual("明るくなりました", "It's brighter now"),
  },
  shade: {
    aim: "light", effect: 0.9, icon: "sun",
    // Phones, dishes and unknown things may simply be black, so only judge what reflects light when lit.
    when({ subject, comparison, exposureChanged }, showing) {
      if (!["person", "food"].includes(subject?.kind) || !comparison || exposureChanged) return null;
      if (comparison.highlights >= (showing ? 110 : 95)) return 0;
      return certainty(comparison.around - comparison.highlights, showing ? 50 : 65, 130);
    },
    live: bilingual("主役が影の中です。光の側へ回りましょう", "In the shade. Move to the lit side"),
    after: bilingual("主役が背景より暗めです。撮り直すなら、光の来る側へ回りましょう。",
      "Your subject is darker than the background. To retake, move to the side the light comes from."),
    fixed: bilingual("主役に光が当たりました", "Your subject is in the light"),
  },
  backlit: {
    aim: "light", effect: 0.65, icon: "sun",
    // Without a known subject, assume that it is near the center.
    when({ subject, light }, showing) {
      if (subject) return null;
      if (light.center >= (showing ? 112 : 102)) return 0;
      return certainty(light.surroundings - light.center, showing ? 50 : 62, 130);
    },
    live: bilingual("中央が暗めです。光の向きを変えましょう", "Dark center. Change the light angle"),
    after: bilingual("中央が周りより暗めです。撮り直すなら、主役に光が当たる向きを試しましょう。",
      "The center is darker than the area around it. To retake, try an angle where light falls on your subject."),
    fixed: bilingual("明るさがそろいました", "The light is more even"),
  },
  bright: {
    aim: "light", effect: 0.55, icon: "sun",
    when: ({ light, exposureChanged }, showing) => exposureChanged ? null
      : certainty(light.brightShare, showing ? 0.33 : 0.38, 0.6),
    live: bilingual("明るめです。光源を枠から外しましょう", "A bit bright. Keep the light out of frame"),
    after: bilingual("明るい部分が広めです。撮り直すなら、光源を枠から外してみましょう。",
      "Large parts of the photo are bright. To retake, keep the light source out of the frame."),
    fixed: bilingual("まぶしさが減りました", "It's less bright now"),
  },
  blown: {
    aim: "light", effect: 0.5, icon: "sun",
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
    live: bilingual("空や窓が白飛び。少し枠から外しましょう", "Sky or window is blown out. Turn a little"),
    after: bilingual("空や窓が白く飛んでいます。撮り直すなら、その部分を減らす向きを試しましょう。",
      "The sky or a window has lost its detail. To retake, try an angle that shows less of it."),
    fixed: bilingual("白飛びが減りました", "Less is blown out now"),
  },
  tilt: {
    aim: "level", effect: 0.7, icon: "level",
    // A large tilt is a choice. The tilt is known only while the level is on.
    when: ({ tilt }, showing) => tilt === null || Math.abs(tilt) > 12 ? null
      : certainty(Math.abs(tilt), showing ? 1 : 2.5, 7),
    live: bilingual("少し傾いています。水平に構えましょう", "Slightly tilted. Hold the camera level"),
    after: bilingual("少し傾いています。水平は「調整する」でも直せます。",
      "The photo is slightly tilted. You can also level it under Adjust."),
    fixed: bilingual("水平になりました", "It's level now"),
  },
  shake: {
    aim: "steady", effect: 0.7, icon: "move",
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
    aim: "background", effect: 0.55, icon: "move",
    when({ comparison, light }, showing) {
      // Colors are hard to tell apart in the dark, and an average color says little in a busy scene.
      if (!comparison || light.mean < 70 || comparison.detail > 0.3) return null;
      const slack = showing ? 6 : 0;
      return comparison.colorGap < 16 + slack && comparison.spreadGap < 9 + slack ? 0.8 : 0;
    },
    live: bilingual("背景に紛れています。背景を変えましょう", "It blends in. Try another background"),
    after: bilingual("主役と背景の色が近めです。撮り直すなら、背景を変えるか、背景から離れましょう。",
      "Your subject and the background look alike. To retake, change the background or move away from it."),
    fixed: bilingual("主役が見分けやすくなりました", "Your subject stands out now"),
  },
  clutter: {
    aim: "background", effect: 0.45, icon: "move",
    when: ({ comparison, genre }, showing) => !comparison || genre === "landscape" ? null
      : certainty(comparison.detail, showing ? 0.34 : 0.42, 0.65),
    live: bilingual("背景がにぎやかです。角度を変えましょう", "Busy background. Try another angle"),
    after: bilingual("主役の周りがにぎやかです。撮り直すなら、背景がすっきりする角度を試しましょう。",
      "The area around your subject is busy. To retake, try an angle with a simpler background."),
    fixed: bilingual("背景がすっきりしました", "The background is simpler now"),
  },
};

function needsFraming(scene) {
  return Object.values(suggestions).some(({ aim, when }) => aim === "frame" && when(scene, false));
}
