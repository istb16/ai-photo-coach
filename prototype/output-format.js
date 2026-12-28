"use strict";

// The format to save in: the choices, their sizes, and how a photo sits in each one.
const modes = document.querySelector("#output-modes");
const presets = {
  feed: { description: t("投稿の枠に残したいものを確認し、投稿用のJPEGを保存できます。") },
  story: { width: 1080, height: 1920, ratio: "9:16", description: t("縦長の画面で写真の見せ方を選び、必要ならテキストを添えられます。") },
  carousel: { width: 1080, height: 1440, ratio: "3:4", description: t("カルーセルに入れる写真ごとに枠を調整し、スワイプして見せたい順番に並べて保存できます。") },
  original: { width: 4, height: 3, ratio: t("元の比率"), description: t("写真全体を元の比率で保存します。横向きで撮ると横長にできます。") },
};
const feedLayouts = {
  "3x4": { width: 1080, height: 1440, ratio: "3:4" },
  "4x5": { width: 1080, height: 1350, ratio: "4:5" },
  square: { width: 1080, height: 1080, ratio: "1:1" },
  landscape: { width: 1080, height: 566, ratio: t("約1.91:1") },
};

const outputChoices = ["purpose", "instagram-format", "post-size", "feed-format"];
let mode = "feed";
let feedFormat = "3x4";

function defaultFraming(fit) {
  return { fit, position: 50 };
}

function originalDimensions(width, height) {
  // Bound the canvas allocation on mobile WebKit while keeping supported camera frames intact.
  return limitedSize(width, height, 4096);
}

function selectedLayout() {
  if (mode === "feed") return feedLayouts[feedFormat];
  if (mode !== "original" || !photo?.image.naturalWidth) return presets[mode];

  const { naturalWidth: width, naturalHeight: height } = photo.image;
  return { ...originalDimensions(width, height), ratio: t("元の比率") };
}

function selectedOutputRatio() {
  const { width, height } = selectedLayout();
  return width / height;
}

function comparisonKey() {
  return mode === "feed" ? `feed-${feedFormat}` : mode;
}

function outputName() {
  if (mode === "carousel") return `${numberName(entries.indexOf(selectedEntry))}.jpg`;
  if (mode === "feed" && feedFormat !== "3x4") return `ai-photo-coach-feed-${feedFormat}.jpg`;
  return `ai-photo-coach-${mode}.jpg`;
}

function chosenOutput() {
  return Object.fromEntries(outputChoices.map((name) => [name, modes.querySelector(`[name="${name}"]:checked`).value]));
}

function outputMode({ purpose, "instagram-format": instagramFormat, "post-size": postSize }) {
  if (purpose === "original") return "original";
  return instagramFormat === "story" ? "story" : postSize;
}

function restoreOutput() {
  const saved = savedChoices.get("output");
  for (const name of outputChoices) checkSavedOption(modes, name, saved[name]);
  const output = chosenOutput();
  mode = outputMode(output);
  feedFormat = output["feed-format"];
}
