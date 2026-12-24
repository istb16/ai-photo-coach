"use strict";

const carouselDesign = (() => {
  const panel = document.querySelector("#carousel-design");
  const layout = document.querySelector("#slide-layout");
  const caption = document.querySelector("#slide-caption");
  const captionLabel = document.querySelector("#slide-caption-label");
  const referenceStatus = document.querySelector("#match-reference");
  const setReference = document.querySelector("#set-match-reference");
  const clearReference = document.querySelector("#clear-match-reference");
  const matchControls = document.querySelector("#match-controls");
  const strength = document.querySelector("#match-strength");
  const value = document.querySelector("#match-value");
  const collageControls = document.querySelector("#collage-controls");
  const collageButton = document.querySelector("#prepare-collage");
  const collagePreview = document.querySelector("#collage-preview");
  const collageSave = document.querySelector("#save-collage");
  const captionCanvas = document.createElement("canvas");
  captionCanvas.lang = document.documentElement.lang;
  captionCanvas.width = 912;
  captionCanvas.height = 100;
  const captionContext = captionCanvas.getContext("2d");
  const samples = new WeakMap();
  const bound = (number, min, max) => Math.min(max, Math.max(min, number));
  let reference = null;
  let collageFile = null;

  function sample(source, image) {
    if (samples.has(source)) return samples.get(source);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, 48, 48);
    const pixels = context.getImageData(0, 0, 48, 48).data;
    let light = 0;
    let redBias = 0;
    let blueBias = 0;
    let midtones = 0;
    let neutral = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 230) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (luma < 32 || luma > 224) continue;
      light += luma;
      midtones += 1;
      if (Math.max(r, g, b) - Math.min(r, g, b) <= 32) {
        neutral += 1;
        redBias += r - luma;
        blueBias += b - luma;
      }
    }
    const result = {
      light: midtones >= 24 ? light / midtones : null,
      neutral: neutral >= Math.max(24, midtones * 0.15) ? [redBias / neutral, blueBias / neutral] : null,
    };
    samples.set(source, result);
    return result;
  }

  function correction(entry, image) {
    if (!reference || reference.entry === entry || !entry.matchStrength) return null;
    const target = sample(entry.source, image);
    const anchor = reference.sample;
    const amount = entry.matchStrength / 100;
    const light = anchor.light !== null && target.light !== null ? bound(anchor.light - target.light, -18, 18) * amount : 0;
    const [red, blue] = anchor.neutral && target.neutral
      ? anchor.neutral.map((channel, index) => bound(channel - target.neutral[index], -10, 10) * amount) : [0, 0];
    return light || red || blue ? { light, red, blue } : null;
  }

  function apply(context, [x, y, width, height], { light, red, blue }) {
    const left = Math.floor(x);
    const top = Math.floor(y);
    const pixels = context.getImageData(left, top, Math.ceil(x + width) - left, Math.ceil(y + height) - top);
    const data = pixels.data;
    const green = -(0.2126 * red + 0.0722 * blue) / 0.7152;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const tone = bound(Math.min((luma - 20) / 30, (235 - luma) / 30), 0, 1);
      // Reduce edits on saturated lighting and on hues common in skin, without detecting faces.
      const skinLike = r - g >= 9 && g - b >= 5 && r - g < 2.5 * (g - b);
      const saturation = bound(1 - chroma / 65, 0, 1);
      const weight = tone * saturation;
      const exposure = skinLike ? light * weight * 0.2 : light * weight;
      const color = skinLike ? 0 : weight;
      data[i] += exposure + red * color;
      data[i + 1] += exposure + green * color;
      data[i + 2] += exposure + blue * color;
    }
    context.putImageData(pixels, left, top);
  }

  function drawSlide(context, canvas, image, entry) {
    const frames = {
      margin: [60, 80, 960, 1280],
      magazine: [84, 64, 912, 1216],
    };
    drawOutput(context, canvas, image, presets.carousel, entry, photoAdjustments.get(entry.source), {
      frame: frames[entry.layout],
      tone: correction(entry, image),
    });
    if (entry.layout !== "magazine" || !entry.caption.trim()) return;
    // Render text in one context so the live and export canvases share glyph rasterization.
    captionContext.fillStyle = "#f4efe5";
    captionContext.fillRect(0, 0, captionCanvas.width, captionCanvas.height);
    captionContext.fillStyle = "#24322d";
    captionContext.textBaseline = "middle";
    captionContext.font = '600 42px -apple-system, "Hiragino Sans", system-ui, sans-serif';
    captionContext.fillText(entry.caption.trim(), 0, 50, captionCanvas.width);
    context.drawImage(captionCanvas, 84, 1295);
  }

  function clearCollage() {
    collageFile = null;
    collagePreview.hidden = collageSave.hidden = true;
    collagePreview.width = collagePreview.height = 0;
  }

  function collageContext() {
    collagePreview.width = 1080;
    collagePreview.height = 1440;
    const context = collagePreview.getContext("2d");
    context.fillStyle = "#f4efe5";
    context.fillRect(0, 0, 1080, 1440);
    return context;
  }

  function drawCollageTile(context, tile, index) {
    const columns = entries.length === 2 ? 1 : 2;
    const width = columns === 1 ? 492 : 468;
    const height = width * 4 / 3;
    const x = columns === 1 || (entries.length === 3 && index === 2) ? (1080 - width) / 2 : 54 + (index % 2) * 504;
    const y = (1440 - height * 2 - 24) / 2 + Math.floor(index / columns) * (height + 24);
    context.imageSmoothingQuality = "high";
    context.drawImage(tile, x, y, width, height);
  }

  function finishCollage(blob) {
    collageFile = new File([blob], "ai-photo-coach-collage.jpg", { type: "image/jpeg" });
    collagePreview.hidden = collageSave.hidden = false;
  }

  function refresh() {
    if (reference && !entries.includes(reference.entry)) reference = null;
    panel.hidden = !entries.length;
    collageControls.hidden = entries.length < 2;
    if (!selectedEntry) return;
    const refIndex = reference ? entries.indexOf(reference.entry) : -1;
    const isReference = refIndex >= 0 && reference.entry === selectedEntry;
    layout.value = selectedEntry.layout;
    caption.value = selectedEntry.caption;
    caption.hidden = captionLabel.hidden = selectedEntry.layout !== "magazine";
    referenceStatus.textContent = refIndex < 0 ? "元写真の明るさと色を見本にして、ほかの写真を控えめに調整します。" : `色合わせの見本 · ${refIndex + 1}枚目`;
    setReference.disabled = !photo?.image.naturalWidth || isReference;
    clearReference.hidden = refIndex < 0;
    matchControls.hidden = refIndex < 0 || isReference;
    strength.value = selectedEntry.matchStrength;
    value.value = `${selectedEntry.matchStrength}%`;
  }

  function change() {
    invalidateCarousel();
    refresh();
    render();
  }

  layout.addEventListener("change", () => {
    selectedEntry.layout = layout.value;
    change();
  });
  caption.addEventListener("input", () => {
    selectedEntry.caption = caption.value;
    change();
  });
  strength.addEventListener("input", () => {
    selectedEntry.matchStrength = strength.valueAsNumber;
    change();
  });
  setReference.addEventListener("click", () => {
    if (!photo?.image.naturalWidth) return;
    try {
      reference = { entry: selectedEntry, sample: sample(selectedEntry.source, photo.image) };
      change();
    } catch {
      showStatus("見本の色を読み取れませんでした。別の写真を試してください。", true);
    }
  });
  clearReference.addEventListener("click", () => {
    reference = null;
    change();
    setReference.focus();
  });
  collageButton.addEventListener("click", () => prepareCarousel(true));
  collageSave.addEventListener("click", () => {
    if (collageFile) downloadFile(collageFile, collageFile.name);
  });

  return { refresh, drawSlide, apply, clearCollage, collageContext, drawCollageTile, finishCollage, collagePreview };
})();
