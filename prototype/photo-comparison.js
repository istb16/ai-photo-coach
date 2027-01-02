"use strict";

// Compare the first photo with the next one in the same format, side by side and by their contours.
const photoComparison = (() => {
  const panel = document.querySelector("#photo-coach");
  const markBefore = document.querySelector("#mark-before");
  const clearBefore = document.querySelector("#clear-before");
  const guide = document.querySelector("#compare-guidance");
  const comparison = document.querySelector("#compare-photos");
  const before = document.querySelector("#compare-before");
  const after = document.querySelector("#compare-after");
  const afterFigure = document.querySelector("#after-figure");
  const contourToggle = document.querySelector("#toggle-contours");
  const contourPanel = document.querySelector("#contour-comparison");
  const contourNote = document.querySelector("#contour-note");
  const contoursBefore = document.querySelector("#contours-before");
  const contoursAfter = document.querySelector("#contours-after");
  const references = new Map();

  let shownAfter = null;
  let afterUrl = null;
  let contoursOpen = false;
  let contourPair = "";

  function updateAfter(file) {
    if (shownAfter === file) return;
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    afterUrl = file ? URL.createObjectURL(file) : null;
    if (afterUrl) after.src = afterUrl;
    else after.removeAttribute("src");
    shownAfter = file;
  }

  function drawContours(image, target, width, height) {
    target.width = width;
    target.height = height;
    const context = target.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height);
    const pixels = data.data;
    const luma = lumaValues(pixels);
    pixels.fill(0);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        const interior = x > 0 && x < width - 1 && y > 0 && y < height - 1;
        const magnitude = interior ? Math.hypot(luma[i + 1] - luma[i - 1], luma[i + width] - luma[i - width]) : 0;
        const value = clamp((magnitude - 20) * 3, 24, 255);
        pixels.fill(value, 4 * i, 4 * i + 3);
        pixels[4 * i + 3] = 255;
      }
    }
    context.putImageData(data, 0, 0);
  }

  async function refreshContours() {
    contourToggle.hidden = !afterUrl;
    contourPanel.hidden = !afterUrl || !contoursOpen;
    contourToggle.setAttribute("aria-expanded", String(!contourPanel.hidden));
    contourToggle.textContent = contoursOpen ? t("輪郭比較を閉じる") : t("輪郭を比べる");
    if (contourPanel.hidden) {
      contourPair = "";
      return;
    }
    const pair = before.src + " " + afterUrl;
    if (contourPair === pair) return;
    contourPair = pair;
    contoursBefore.hidden = contoursAfter.hidden = true;
    contourNote.textContent = t("輪郭を表示しています。");
    try {
      await Promise.all([before.decode(), after.decode()]);
      if (contourPair !== pair) return;
      const ratio = 240 / Math.max(before.naturalWidth, before.naturalHeight);
      const width = Math.max(1, Math.round(before.naturalWidth * ratio));
      const height = Math.max(1, Math.round(before.naturalHeight * ratio));
      drawContours(before, contoursBefore, width, height);
      drawContours(after, contoursAfter, width, height);
      contoursBefore.hidden = contoursAfter.hidden = false;
      contourNote.textContent = t("同じ投稿の枠を同じ大きさで表示しています。白い線は明暗の境目です。模様やノイズにも線が出ます。");
    } catch {
      if (contourPair === pair) contourNote.textContent = t("輪郭を表示できませんでした。写真の比較は引き続き使えます。");
    }
  }

  function refresh() {
    const single = mode === "feed" || mode === "story";
    const source = single ? activeSource() : null;
    const hasImage = Boolean(source && photo?.image.naturalWidth);
    const reference = references.get(comparisonKey());
    const second = reference && photoLayers.first(reference.source) !== photoLayers.first(source) ? prepared : null;
    panel.hidden = !hasImage && !reference;
    markBefore.disabled = !hasImage || !prepared;
    markBefore.textContent = reference ? t("最初の一枚を入れ替える") : t("最初の一枚にする");
    clearBefore.hidden = !reference;
    comparison.hidden = !reference;
    afterFigure.hidden = !second;
    if (!reference) before.removeAttribute("src");
    else if (before.getAttribute("src") !== reference.url) before.src = reference.url;
    updateAfter(second);
    comparisonCard.refresh(single ? comparisonKey() : null, source, hasImage && prepared, reference);
    if (!reference) contoursOpen = false;
    refreshContours();
    guide.textContent = second
      ? t("同じ投稿比率で、残したいものや写り方の違いを見比べられます。")
      : t("最初の一枚を指定してから、次の写真を選ぶかカメラで撮ってください。");
  }

  markBefore.addEventListener("click", () => {
    if (!prepared || mode === "carousel") return;
    const previous = references.get(comparisonKey());
    if (previous) URL.revokeObjectURL(previous.url);
    const { fit, position } = settings();
    const source = activeSource();
    references.set(comparisonKey(), {
      source, url: URL.createObjectURL(prepared),
      cardPhoto: comparisonCard.capture(photo.image, { fit, position }, photoAdjustments.get(source)),
    });
    refresh();
    showStatus(t("最初の一枚に指定しました。次の写真を選ぶか、カメラで撮影してください。"));
  });
  clearBefore.addEventListener("click", () => {
    const reference = references.get(comparisonKey());
    if (!reference) return;
    URL.revokeObjectURL(reference.url);
    references.delete(comparisonKey());
    markBefore.focus();
    refresh();
  });
  contourToggle.addEventListener("click", () => {
    contoursOpen = !contoursOpen;
    refreshContours();
  });

  function dispose() {
    references.forEach(({ url }) => URL.revokeObjectURL(url));
    references.clear();
    updateAfter(null);
  }

  return { refresh, dispose };
})();
