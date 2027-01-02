"use strict";

const comparisonCard = (() => {
  const panel = document.querySelector("#comparison-card");
  const kind = document.querySelector("#card-kind");
  const retake = kind.querySelector('[value="retake"]');
  const retakeHelp = document.querySelector("#card-retake-help");
  const note = document.querySelector("#card-note");
  const status = document.querySelector("#card-status");
  const preview = document.querySelector("#card-preview");
  const save = document.querySelector("#save-card");
  const share = document.querySelector("#share-card");

  let key = null;
  let source = null;
  let reference;
  let preparedPhoto = null;
  let file = null;
  let revision = 0;
  let timer;

  function capture(image, framing, adjustments) {
    const { width, height } = selectedLayout();
    const target = createCanvas(width, height);
    const drawing = target.getContext("2d");
    if (!drawing) return null;
    drawOutput(drawing, target, image, limitedSize(width, height, 850), { fit: framing.fit, position: framing.position }, adjustments);
    return target;
  }

  // The photo as it was before every edit, also those that later ones were stacked on.
  async function captureOriginal(framing) {
    const original = photoLayers.first(source);
    if (original === source) return capture(photo.image, framing, photoAdjustments.none);
    const resource = openImage(original);
    try {
      await resource.image.decode();
      return capture(resource.image, framing, photoAdjustments.none);
    } finally {
      releaseImage(resource);
    }
  }

  function drawNote(context, text, y) {
    if (!text) return;
    context.font = `700 31px ${outputFont}`;
    context.fillText(t("試したこと"), 62, y);
    for (const line of wrapText(context, text, `400 42px ${outputFont}`, 956)) context.fillText(line, 62, y += 57, 956);
  }

  function drawCard(context, first, second, type, text) {
    const isStory = key === "story";
    const isEdit = type === "edit";
    const headlineY = isStory ? 335 : 150;
    const photoTop = isStory ? 480 : 292;
    const photoHeight = isStory ? 830 : 620;
    const cells = [
      { thumb: first, x: 62, label: isEdit ? t("調整前") : t("最初の写真") },
      { thumb: second, x: 552, label: isEdit ? t("調整後") : t("次の写真") },
    ];
    context.fillStyle = outputPaper;
    context.fillRect(0, 0, preview.width, preview.height);
    context.fillStyle = "#234338";
    context.font = `700 72px ${outputFont}`;
    context.fillText(isEdit ? t("画像編集") : t("撮り直し"), 62, headlineY);
    for (const { thumb, x, label } of cells) {
      context.fillStyle = "#234338";
      context.font = `700 36px ${outputFont}`;
      context.fillText(label, x, photoTop - 24);
      context.fillStyle = "#e4ded2";
      context.fillRect(x, photoTop, 466, photoHeight);
      const scale = Math.min(466 / thumb.width, photoHeight / thumb.height);
      const width = thumb.width * scale;
      const height = thumb.height * scale;
      context.drawImage(thumb, x + (466 - width) / 2, photoTop + (photoHeight - height) / 2, width, height);
    }
    context.fillStyle = outputInk;
    drawNote(context, text, photoTop + photoHeight + 88);
  }

  async function generate(expected) {
    try {
      const { image } = photo;
      const config = settings();
      const second = capture(image, config, photoAdjustments.get(source));
      const first = kind.value === "edit" ? await captureOriginal(config) : reference.cardPhoto;
      if (expected !== revision) return;
      const context = preview.getContext("2d");
      if (!first || !second || !context) throw new Error("Canvas unavailable");
      preview.width = 1080;
      preview.height = key === "story" ? 1920 : 1350;
      drawCard(context, first, second, kind.value, note.value.trim());
      const blob = await encodeJPEG(preview);
      if (expected !== revision) return;
      const filename = key === "story" ? "ai-photo-coach-story-card.jpg" : "ai-photo-coach-post-card.jpg";
      file = jpegFile(blob, filename);
      preview.hidden = false;
      save.disabled = false;
      share.hidden = !canShareFile(file);
      status.textContent = key === "story" ? t("ストーリーズ用 · 9:16") : t("投稿用 · 4:5");
    } catch {
      if (expected === revision) status.textContent = t("カードを作れませんでした。写真か入力内容を選び直してください。");
    }
  }

  function schedule() {
    const expected = ++revision;
    clearTimeout(timer);
    file = null;
    save.disabled = true;
    share.hidden = true;
    preview.hidden = true;
    if (panel.hidden || !panel.open || !preparedPhoto) {
      status.textContent = "";
      return;
    }
    status.textContent = t("カードを準備しています。");
    timer = setTimeout(() => generate(expected), 120);
  }

  function refresh(nextKey, nextSource, nextPhoto, nextReference) {
    if (key === nextKey && source === nextSource && preparedPhoto === nextPhoto && reference === nextReference) return;
    if (key !== nextKey || source !== nextSource || reference !== nextReference) {
      note.value = "";
      retake.disabled = !nextReference?.cardPhoto || photoLayers.first(nextReference.source) === photoLayers.first(nextSource);
      retakeHelp.hidden = !retake.disabled;
      kind.value = retake.disabled ? "edit" : "retake";
    }
    key = nextKey;
    source = nextSource;
    reference = nextReference;
    preparedPhoto = nextPhoto;
    panel.hidden = !key || !source;
    schedule();
  }

  panel.addEventListener("toggle", schedule);
  kind.addEventListener("change", schedule);
  note.addEventListener("input", schedule);
  save.addEventListener("click", () => {
    if (file) saveImage(file);
  });
  share.addEventListener("click", async () => {
    const sharedFile = file;
    if (!sharedFile || await shareFile(sharedFile)) return;
    if (sharedFile === file) status.textContent = t("共有を開けませんでした。「カードを保存」を試してください。");
  });

  return { capture, refresh };
})();
