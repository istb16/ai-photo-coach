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
  const original = { brightness: 0, angle: 0 };
  const font = '-apple-system, "Hiragino Sans", system-ui, sans-serif';

  let key = null;
  let source = null;
  let reference;
  let preparedPhoto = null;
  let file = null;
  let revision = 0;
  let timer;

  function capture(image, framing, adjustments) {
    const layout = selectedLayout();
    const scale = Math.min(1, 850 / Math.max(layout.width, layout.height));
    const target = document.createElement("canvas");
    const drawing = target.getContext("2d");
    if (!drawing) return null;
    drawOutput(drawing, target, image, {
      width: Math.max(1, Math.round(layout.width * scale)),
      height: Math.max(1, Math.round(layout.height * scale)),
    }, { fit: framing.fit, position: framing.position }, adjustments);
    return target;
  }

  function drawNote(context, text, y) {
    if (!text) return;
    context.font = `700 31px ${font}`;
    context.fillText("試したこと", 62, y);
    context.font = `400 42px ${font}`;
    let line = "";
    for (const letter of text) {
      if (context.measureText(line + letter).width > 956 && line) {
        context.fillText(line, 62, y += 57, 956);
        line = "";
      }
      line += letter;
    }
    context.fillText(line, 62, y + 57, 956);
  }

  function drawCard(context, first, second, type, text) {
    const isStory = key === "story";
    const isEdit = type === "edit";
    const headlineY = isStory ? 335 : 150;
    const photoTop = isStory ? 480 : 292;
    const photoHeight = isStory ? 830 : 620;
    const cells = [
      { thumb: first, x: 62, label: isEdit ? "調整前" : "最初の写真" },
      { thumb: second, x: 552, label: isEdit ? "調整後" : "次の写真" },
    ];
    context.fillStyle = "#f4efe5";
    context.fillRect(0, 0, preview.width, preview.height);
    context.fillStyle = "#234338";
    context.font = `700 72px ${font}`;
    context.fillText(isEdit ? "画像編集" : "撮り直し", 62, headlineY);
    for (const { thumb, x, label } of cells) {
      context.fillStyle = "#234338";
      context.font = `700 36px ${font}`;
      context.fillText(label, x, photoTop - 24);
      context.fillStyle = "#e4ded2";
      context.fillRect(x, photoTop, 466, photoHeight);
      const scale = Math.min(466 / thumb.width, photoHeight / thumb.height);
      const width = thumb.width * scale;
      const height = thumb.height * scale;
      context.drawImage(thumb, x + (466 - width) / 2, photoTop + (photoHeight - height) / 2, width, height);
    }
    context.fillStyle = "#24322d";
    drawNote(context, text, photoTop + photoHeight + 88);
  }

  async function generate(expected) {
    try {
      const { image } = photo;
      const config = settings();
      const second = capture(image, config, photoAdjustments.get(source));
      const first = kind.value === "edit" ? capture(image, config, original) : reference.cardPhoto;
      const context = preview.getContext("2d");
      if (!first || !second || !context) throw new Error("Canvas unavailable");
      preview.width = 1080;
      preview.height = key === "story" ? 1920 : 1350;
      drawCard(context, first, second, kind.value, note.value.trim());
      const blob = await encode(preview);
      if (expected !== revision) return;
      const filename = key === "story" ? "ai-photo-coach-story-card.jpg" : "ai-photo-coach-post-card.jpg";
      file = new File([blob], filename, { type: "image/jpeg" });
      preview.hidden = false;
      save.disabled = false;
      share.hidden = !navigator.share || !navigator.canShare?.({ files: [file] });
      status.textContent = key === "story" ? "ストーリー用 · 9:16" : "投稿用 · 4:5";
    } catch {
      if (expected === revision) status.textContent = "カードを作れませんでした。写真か入力内容を選び直してください。";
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
    status.textContent = "カードを準備しています。";
    timer = setTimeout(() => generate(expected), 120);
  }

  function refresh(nextKey, nextSource, nextPhoto, nextReference) {
    if (key === nextKey && source === nextSource && preparedPhoto === nextPhoto && reference === nextReference) return;
    if (key !== nextKey || source !== nextSource || reference !== nextReference) {
      note.value = "";
      retake.disabled = !nextReference?.cardPhoto || nextReference.source === nextSource;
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
    if (file) downloadFile(file, file.name);
  });
  share.addEventListener("click", async () => {
    const sharedFile = file;
    if (!sharedFile) return;
    try {
      await navigator.share({ files: [sharedFile] });
    } catch (error) {
      if (sharedFile === file && error.name !== "AbortError") {
        status.textContent = "共有を開けませんでした。「カードを保存」を試してください。";
      }
    }
  });

  return { capture, refresh };
})();
