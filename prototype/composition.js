"use strict";

// For the front camera, whose preview shows the line on the other side.
const mirroredGuide = t("線に寄せ、反対側に余白を残しましょう");

// Guides fit on one line of a phone screen while framing. `help` is the matching section of the advice guide.
const compositionPresets = {
  person: {
    full: { label: t("全身"), guide: t("頭上と足元に余白を残しましょう"), help: "full" },
    upper: { label: t("上半身"), guide: t("目元を上の線に近づけましょう"), help: "eyes", y: 1 / 3 },
    gaze: { label: t("視線の先に余白"), guide: t("視線の先に余白を残しましょう"), help: "gaze", y: 1 / 3 },
  },
  food: {
    plate: { label: t("皿全体"), guide: t("真上から、皿全体を中央に"), help: "food", x: 0.5, y: 0.5 },
    detail: { label: t("高さ・断面"), guide: t("斜めから高さや断面を見せましょう"), help: "food", x: 0.5 },
    thirds: { label: t("左寄せ"), guide: t("左の線に寄せ、右に余白を残しましょう"), mirroredGuide, help: "food", x: 1 / 3 },
  },
  object: {
    center: { label: t("中央"), guide: t("中央に置き、周りに余白を残しましょう"), help: "position", x: 0.5 },
    left: { label: t("左寄せ"), guide: t("左の線に寄せ、右に余白を残しましょう"), mirroredGuide, help: "position", x: 1 / 3 },
    right: { label: t("右寄せ"), guide: t("右の線に寄せ、左に余白を残しましょう"), mirroredGuide, help: "position", x: 2 / 3 },
  },
  plush: {
    subject: { label: t("ぬいを主役に"), guide: t("ぬいの目の高さで中央に収めましょう"), help: "plush", x: 0.5, y: 0.5 },
    place: { label: t("場所も見せる"), guide: t("ぬいを下の線に置き、景色も入れましょう"), help: "plush", y: 2 / 3 },
  },
  landscape: {
    sky: { label: t("空を広く"), guide: t("水平線を下の線に合わせ、空を広く"), help: "landscape", y: 2 / 3 },
    ground: { label: t("地上を広く"), guide: t("水平線を上の線に合わせ、地上を広く"), help: "landscape", y: 1 / 3 },
    reflection: { label: t("水面の反射"), guide: t("水面の境目を中央に合わせましょう"), help: "landscape", y: 0.5 },
  },
};

// In automatic mode, a well-placed subject gets the tip for its kind. The advice guide has a section for each kind.
const subjectGuides = {
  animal: t("目の高さに下げ、向く先に余白を"),
  drink: t("縁まで入れ、背景に光を入れましょう"),
  plush: compositionPresets.plush.subject.guide,
  plant: t("葉や花に寄るか、背景を離しましょう"),
  vehicle: t("斜め前から、進む先に余白を"),
  goods: t("周りを空け、余白をそろえましょう"),
};
// These kinds need room ahead of them, so they may sit on a thirds line.
const kindsWithRoomAhead = ["animal", "vehicle"];
