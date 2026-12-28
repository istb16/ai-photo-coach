"use strict";

// The finished picture: draw the photo in its format, then keep a JPEG ready to save or share.
const save = document.querySelector("#save");
const share = document.querySelector("#share");
let renderId = 0;
let encodeTimer;
let prepared = null;

function drawOutput(drawing, target, image, layout, config, adjustments, options = {}) {
  if (target.width !== layout.width) target.width = layout.width;
  if (target.height !== layout.height) target.height = layout.height;
  const { width, height } = target;
  const [left, offset, frameWidth, frameHeight] = options.frame ?? [0, 0, width, height];
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  const cover = config.fit === "cover";
  const title = config.title?.trim();
  const top = !cover && title ? 325 : 0;
  const bottom = !cover && title ? 200 : 0;

  drawing.clearRect(0, 0, width, height);
  drawing.imageSmoothingQuality = "high";
  let crop = [0, 0, sourceWidth, sourceHeight];
  let destination = [left, offset, frameWidth, frameHeight];
  if (cover) {
    crop = coverFrame(sourceWidth, sourceHeight, frameWidth / frameHeight, config.position / 100);
  } else {
    const photoArea = frameHeight - top - bottom;
    const scale = Math.min(frameWidth / sourceWidth, photoArea / sourceHeight);
    const drawWidth = sourceWidth * scale;
    const drawHeight = sourceHeight * scale;
    destination = [left + (frameWidth - drawWidth) / 2, offset + top + (photoArea - drawHeight) / 2, drawWidth, drawHeight];
  }
  photoAdjustments.draw(drawing, image, crop, destination, adjustments);
  if (options.tone) carouselDesign.apply(drawing, destination, options.tone);
  drawing.save();
  drawing.globalCompositeOperation = "destination-over";
  drawing.fillStyle = outputPaper;
  drawing.fillRect(0, 0, width, height);
  drawing.restore();

  if (title) {
    drawing.font = `600 58px ${outputFont}`;
    drawing.textAlign = "center";
    drawing.textBaseline = "middle";
    const labelWidth = Math.min(width - 128, Math.ceil(drawing.measureText(title).width) + 56);
    drawing.fillStyle = outputPaper;
    drawing.fillRect((width - labelWidth) / 2, 213, labelWidth, 84);
    drawing.fillStyle = outputInk;
    drawing.fillText(title, width / 2, 255, labelWidth - 44);
  }
}

function invalidateOutput() {
  renderId += 1;
  clearTimeout(encodeTimer);
  prepared = null;
  syncOutputActions();
}

function scheduleOutput(makeJPEG) {
  const revision = renderId;
  const name = outputName();
  encodeTimer = setTimeout(async () => {
    try {
      const blob = await makeJPEG();
      if (revision !== renderId) return;

      prepared = jpegFile(blob, name);
      syncOutputActions();
      photoComparison.refresh();
    } catch {
      if (revision === renderId) showStatus(t("JPEGを準備できませんでした。写真を選び直してください。"), true);
    }
  }, 150);
}

function syncOutputActions() {
  const shareable = Boolean(prepared) && canShareFile(prepared);
  save.disabled = !prepared;
  share.hidden = !shareable;
  share.disabled = !shareable;
  shotReview.syncOutput(Boolean(prepared), shareable);
}

async function saveOutput() {
  const file = prepared;
  if (!file || !await saveImage(file)) return;
  if (file === prepared) showStatus(t("JPEGの保存を開始しました。"));
}

async function shareOutput() {
  const file = prepared;
  if (!file || await shareFile(file)) return;
  if (file === prepared) showStatus(t("共有を開けませんでした。保存を試してください。"), true);
}

save.addEventListener("click", saveOutput);
share.addEventListener("click", shareOutput);
