"use strict";

const input = document.querySelector("#photo-input");
const pick = document.querySelector("#pick");
const sample = document.querySelector("#sample");
const photoStart = document.querySelector("#photo-start");
const startPick = document.querySelector("#start-pick");
const startSample = document.querySelector("#start-sample");
const editorHeading = document.querySelector("#editor-heading");
const editorWorkspace = document.querySelector("#editor-workspace");
const canvas = document.querySelector("#preview");
const previewFrame = document.querySelector(".preview-frame");
const formatTool = document.querySelector("#tool-format");
const toolTabs = document.querySelector("#tool-tabs");
const openPhotos = document.querySelector("#open-photos");
const editorBack = document.querySelector("#editor-back");
const emptyPreview = document.querySelector("#empty-preview");
const sourceSize = document.querySelector("#source-size");
const status = document.querySelector("#status");
const framing = document.querySelector("#framing");
const positionControls = document.querySelector("#position-controls");
const position = document.querySelector("#position");
const positionLabel = document.querySelector("#position-label");
const positionHint = document.querySelector("#position-hint");
const modes = document.querySelector("#output-modes");
const instagramOptions = document.querySelector("#instagram-options");
const postPhotos = document.querySelector("#post-photos");
const feedFormats = document.querySelector("#feed-formats");
const storyOptions = document.querySelector("#story-options");
const storyTitle = document.querySelector("#story-title");
const carouselControls = document.querySelector("#carousel-controls");
const carouselList = document.querySelector("#carousel-list");
const carouselCount = document.querySelector("#carousel-count");
const save = document.querySelector("#save");
const share = document.querySelector("#share");
const bundle = document.querySelector("#bundle");

const context = canvas.getContext("2d");
const maxPhotos = 4;
const example = { url: "sample.jpg" };
const secondExample = { url: "sample-second.jpg" };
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

function defaultFraming(fit) {
  return { fit, position: 50 };
}

function defaultSingleFraming() {
  return { feed: new Map(), story: { ...defaultFraming("contain"), title: "" } };
}

let mode = "feed";
let singleSource = null;
let feedFormat = "3x4";
let standardFraming = defaultSingleFraming();
const takeFramings = new WeakMap();
const originalSettings = defaultFraming("contain");
let carouselStarted = false;
let selectedEntry = null;
const entries = [];
let photo = null;
let requestId = 0;
let renderId = 0;
let encodeTimer;
let prepared = null;
let preparedZip = null;
let exporting = false;
let startOpen = false;

function showStatus(message, error = false) {
  status.textContent = message;
  status.toggleAttribute("data-error", error);
  shotReview.showMessage(message, error);
}

function singleFraming() {
  return takeFramings.get(singleSource) ?? standardFraming;
}

function settings() {
  if (mode === "carousel") return selectedEntry;
  if (mode === "story") return singleFraming().story;
  if (mode === "original") return originalSettings;
  const { feed } = singleFraming();
  if (!feed.has(feedFormat)) feed.set(feedFormat, defaultFraming("cover"));
  return feed.get(feedFormat);
}

function activeSource() {
  return mode === "carousel" ? selectedEntry?.source : singleSource;
}

function syncEditorEntry() {
  const hasSource = Boolean(activeSource());
  const atStart = !editorView.hidden && (!hasSource || startOpen);
  const editing = !editorView.hidden && !atStart;
  const focusMoving = atStart
    ? editorView.contains(document.activeElement)
    : photoStart.contains(document.activeElement);
  photoStart.hidden = !atStart;
  editorHeading.hidden = !editing;
  editorWorkspace.hidden = !editing;
  document.body.classList.toggle("editing", editing);
  // The camera and the editor share one set of format choices.
  if (editing !== formatTool.contains(modes)) {
    if (editing) formatTool.prepend(modes);
    else editorView.before(modes);
  }
  cameraMode.hidden = atStart;
  editMode.hidden = !hasSource && atStart;
  editMode.textContent = atStart ? t("編集に戻る") : t("写真を整える");
  if (focusMoving && !editorView.hidden) {
    document.querySelector(atStart ? "#start-title" : "#editor-title").focus({ preventScroll: true });
  }
}

function openTool(name) {
  for (const tab of toolTabs.children) {
    const active = tab.dataset.tool === name;
    tab.setAttribute("aria-pressed", String(active));
    document.querySelector(`#tool-${tab.dataset.tool}`).hidden = !active;
  }
  photoAdjustments.refreshObservation();
}

function syncTools() {
  const unavailable = { original: ["framing", "compare"], carousel: ["compare"] }[mode] ?? [];
  for (const tab of toolTabs.children) {
    tab.hidden = unavailable.includes(tab.dataset.tool);
    if (tab.hidden && tab.getAttribute("aria-pressed") === "true") openTool("format");
  }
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

function numberName(index) {
  return String(index + 1).padStart(2, "0");
}

function updateBundleButton() {
  bundle.hidden = mode !== "carousel" || entries.length < 2;
  bundle.disabled = exporting;
  bundle.textContent = exporting ? t("ZIPを準備中") : preparedZip ? t("ZIPを保存") : t("ZIPを準備");
}

function invalidateCarousel() {
  preparedZip = null;
  carouselDesign.clearCollage();
  updateBundleButton();
}

function invalidateOutput() {
  renderId += 1;
  clearTimeout(encodeTimer);
  prepared = null;
  syncOutputActions();
}

function syncOutputActions() {
  const shareable = Boolean(prepared) && canShareFile(prepared);
  save.disabled = !prepared;
  share.hidden = !shareable;
  share.disabled = !shareable;
  shotReview.syncOutput(Boolean(prepared), shareable);
}

function releasePhoto() {
  releaseImage(photo);
  photo = null;
}

function updateModeUI() {
  const layout = selectedLayout();
  document.querySelector("#editor-description").textContent = presets[mode].description;
  instagramOptions.hidden = mode === "original";
  postPhotos.hidden = mode !== "feed" && mode !== "carousel";
  feedFormats.hidden = mode !== "feed";
  previewFrame.style.aspectRatio = String(selectedOutputRatio());
  document.querySelector("#preview-ratio").textContent = layout.ratio;
  document.querySelector("#output-size").textContent = mode === "original"
    ? t("JPEG · 寸法は写真を選んで確認")
    : `JPEG · ${layout.width} × ${layout.height} px`;
  framing.hidden = mode === "original";
  previewFrame.classList.toggle("is-story", mode === "story");
  storyOptions.hidden = mode !== "story";
  storyTitle.value = singleFraming().story.title;
  carouselControls.hidden = mode !== "carousel";
  input.multiple = mode === "carousel";
  pick.textContent = input.multiple ? t("写真を追加") : t("写真を選ぶ");
  pick.disabled = !context || (input.multiple && entries.length >= maxPhotos);
  sample.disabled = pick.disabled;
  startPick.disabled = pick.disabled;
  startSample.disabled = sample.disabled;
  openPhotos.hidden = mode !== "carousel";
  save.setAttribute("aria-label", mode === "carousel" ? t("この写真を保存") : t("JPEGを保存"));
  syncTools();
  updateBundleButton();
}

function renderCarousel() {
  carouselCount.textContent = t("{count} / {max}枚 · 2枚からまとめて保存", { count: entries.length, max: maxPhotos });
  const rows = entries.map((entry, index) => {
    const row = document.createElement("li");
    const label = index === 0 ? t("1枚目・カバー") : t("{number}枚目", { number: index + 1 });
    const select = button(label, () => {
      selectedEntry = entry;
      refreshCarousel();
      loadActive();
      carouselList.querySelector('[aria-pressed="true"]')?.focus();
    }, false, "secondary photo-choice");
    select.setAttribute("aria-pressed", String(entry === selectedEntry));

    function move(direction) {
      const next = index + direction;
      [entries[index], entries[next]] = [entries[next], entries[index]];
      invalidateCarousel();
      refreshCarousel();
      loadActive();
      carouselList.children[next]?.querySelector(".photo-choice")?.focus();
    }

    const earlier = button(t("前へ"), () => move(-1), index === 0);
    earlier.setAttribute("aria-label", t("{name}を前へ", { name: label }));
    const later = button(t("後ろへ"), () => move(1), index + 1 === entries.length);
    later.setAttribute("aria-label", t("{name}を後ろへ", { name: label }));
    const remove = button(t("削除"), () => {
      entries.splice(index, 1);
      if (selectedEntry === entry) selectedEntry = entries[Math.min(index, entries.length - 1)] ?? null;
      invalidateCarousel();
      refreshCarousel();
      loadActive();
      (carouselList.querySelector('[aria-pressed="true"]') ?? pick).focus();
    });
    remove.setAttribute("aria-label", t("{name}を削除", { name: label }));
    row.append(select, earlier, later, remove);
    return row;
  });
  carouselList.replaceChildren(...rows);
}

function refreshCarousel() {
  renderCarousel();
  updateModeUI();
}

function syncFramingInputs() {
  const config = settings();
  framing.querySelector(`[value="${config.fit}"]`).checked = true;
  position.value = String(config.position);
  if (mode === "story") storyTitle.value = config.title;
}

async function loadActive(message = "") {
  syncEditorEntry();
  const source = activeSource();
  shotReview.show(source);
  const selection = ++requestId;
  invalidateOutput();
  releasePhoto();
  carouselDesign.refresh();
  framing.disabled = true;
  storyTitle.disabled = true;
  positionControls.hidden = true;
  canvas.hidden = true;
  emptyPreview.hidden = false;
  sourceSize.hidden = true;
  photoAdjustments.refresh(null, null);
  if (mode === "original") document.querySelector("#output-size").textContent = t("JPEG · 寸法は写真を選んで確認");
  photoCoach.refresh();

  if (!source || !context) {
    showStatus(message);
    return;
  }

  showStatus(t("写真を読み込んでいます。"));
  try {
    const resource = openImage(source);
    photo = resource;
    await resource.image.decode();
    if (selection !== requestId) return;
    if (!resource.image.naturalWidth || !resource.image.naturalHeight) throw new Error("The image has no size.");

    syncFramingInputs();
    framing.disabled = false;
    storyTitle.disabled = false;
    sourceSize.textContent = source.file
      ? `${resource.image.naturalWidth} × ${resource.image.naturalHeight} px`
      : t("見本画像");
    sourceSize.hidden = false;
    emptyPreview.hidden = true;
    canvas.hidden = false;
    showStatus(message);
    render();
  } catch {
    if (selection !== requestId) return;
    releasePhoto();
    showStatus(t("写真を読み込めませんでした。別の写真か、JPEG形式の写真を選んでください。"), true);
  }
}

function addCarousel(sources, message = "") {
  carouselStarted = true;
  const added = sources.slice(0, maxPhotos - entries.length);
  if (added.length) {
    const start = entries.length;
    for (const source of added) {
      entries.push({ source, ...defaultFraming("contain"), layout: "plain", caption: "", matchStrength: 60 });
    }
    selectedEntry = entries[start];
    invalidateCarousel();
  }
  refreshCarousel();
  const limited = added.length < sources.length ? t("カルーセルに選べる写真は{max}枚までです。", { max: maxPhotos }) : "";
  return loadActive(limited || message);
}

function selectPhoto(file, message = "", { cameraJPEG = false, take = null } = {}) {
  const source = file && { file, cameraJPEG, take };
  if (take) {
    takeFramings.set(source, defaultSingleFraming());
    shotReview.add(source);
  }
  if (mode === "carousel") {
    const sources = source ? [source] : entries.length ? [secondExample] : [example, secondExample];
    return addCarousel(sources, message);
  }
  singleSource = source || example;
  standardFraming = defaultSingleFraming();
  return loadActive(message);
}

function editSource(source) {
  singleSource = source;
  loadActive();
}

function switchOutput(next) {
  const previousSource = activeSource();
  mode = next;
  if (next === "carousel" && !carouselStarted && previousSource) {
    return addCarousel([previousSource]);
  }
  if (next !== "carousel" && !singleSource && previousSource) singleSource = previousSource;
  refreshCarousel();
  return loadActive();
}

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

function updatePositionControls(sourceRatio, outputRatio, fit) {
  const wider = sourceRatio > outputRatio;
  positionControls.hidden = fit !== "cover" || Math.abs(sourceRatio - outputRatio) < 0.0001;
  positionLabel.textContent = wider ? t("枠の位置（左右）") : t("枠の位置（上下）");
  positionHint.textContent = wider ? t("左端から右端の間で枠を動かせます。") : t("上端から下端の間で枠を動かせます。");
}

function outputName() {
  if (mode === "carousel") return `${numberName(entries.indexOf(selectedEntry))}.jpg`;
  if (mode === "feed" && feedFormat !== "3x4") return `ai-photo-coach-feed-${feedFormat}.jpg`;
  return `ai-photo-coach-${mode}.jpg`;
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
      photoCoach.refresh();
    } catch {
      if (revision === renderId) showStatus(t("JPEGを準備できませんでした。写真を選び直してください。"), true);
    }
  }, 150);
}

function render() {
  if (!photo?.image.naturalWidth || !context) return;
  invalidateOutput();
  const { image } = photo;
  const layout = selectedLayout();
  const config = settings();
  const ratio = layout.width / layout.height;
  const original = mode === "original";
  const source = activeSource();
  const adjustments = photoAdjustments.get(source);
  const preserveCameraJPEG = original && source.cameraJPEG
    && !adjustments.angle && !adjustments.brightness
    && image.naturalWidth === layout.width && image.naturalHeight === layout.height;
  if (original) {
    previewFrame.style.aspectRatio = String(ratio);
    document.querySelector("#output-size").textContent = `JPEG · ${layout.width} × ${layout.height} px`;
  }

  updatePositionControls(image.naturalWidth / image.naturalHeight, ratio, config.fit);

  if (mode === "carousel") {
    carouselDesign.drawSlide(context, canvas, image, config);
    carouselDesign.refresh();
  } else {
    drawOutput(context, canvas, image, layout, config, adjustments);
    shotReview.draw(canvas);
  }
  photoAdjustments.refresh(source, image);
  photoCoach.refresh();
  scheduleOutput(() => preserveCameraJPEG ? source.file : encodeJPEG(canvas, original ? 0.97 : 0.92));
}

function changeLayout() {
  const config = settings();
  if (!config) return;
  config.fit = framing.querySelector(":checked")?.value ?? config.fit;
  config.position = position.valueAsNumber;
  if (mode === "story") config.title = storyTitle.value;
  if (mode === "carousel") invalidateCarousel();
  showStatus("");
  render();
}

function changePhotoAdjustments() {
  if (entries.some(({ source }) => source === activeSource())) invalidateCarousel();
  showStatus("");
  render();
}

async function prepareCarousel(collage = false) {
  if (exporting || entries.length < 2) return;
  if (!collage && preparedZip) {
    downloadFile(preparedZip);
    showStatus(t("ZIPの保存を開始しました。"));
    return;
  }
  if (collage) carouselDesign.clearCollage();

  exporting = true;
  invalidateOutput();
  requestId += 1;
  releasePhoto();
  photoAdjustments.refresh(null, null);
  const navigation = [editorBack, cameraMode, practiceMode, receiptMode];
  for (const control of [modes, carouselControls, framing, pick, sample, position, ...navigation]) {
    control.disabled = true;
  }
  updateBundleButton();

  const working = document.createElement("canvas");
  const drawing = working.getContext("2d");
  const files = [];
  let completed = 0;
  let failed = false;
  try {
    const collageDrawing = collage ? carouselDesign.collageContext() : null;
    for (const entry of entries) {
      showStatus(t("{number} / {total}枚目を準備しています。", { number: completed + 1, total: entries.length }));
      const resource = openImage(entry.source);
      try {
        await resource.image.decode();
        carouselDesign.drawSlide(drawing, working, resource.image, entry);
        if (collageDrawing) {
          carouselDesign.drawCollageTile(collageDrawing, working, completed);
        } else {
          files.push(jpegFile(await encodeJPEG(working), `${numberName(completed)}.jpg`));
        }
        completed += 1;
      } finally {
        releaseImage(resource);
      }
    }
    if (collage) carouselDesign.finishCollage(await encodeJPEG(carouselDesign.collagePreview));
    else preparedZip = await createImageZip(files, "ai-photo-coach-carousel.zip");
  } catch {
    failed = true;
    if (collage) carouselDesign.clearCollage();
  } finally {
    working.width = 0;
    working.height = 0;
    exporting = false;
    for (const control of [modes, carouselControls, position, ...navigation]) control.disabled = false;
    updateModeUI();
    const ready = collage ? t("コラージュができました。仕上がりを確認して保存できます。") : t("ZIPの準備ができました。「ZIPを保存」を押してください。");
    await loadActive(failed ? "" : ready);
    if (failed) showStatus(t("{number}枚目から先を準備できませんでした。写真を確認して、もう一度試してください。", { number: Math.min(completed + 1, entries.length) }), true);
  }
}

function importFiles(files) {
  startOpen = false;
  if (mode === "carousel") addCarousel(files.map((file) => ({ file })));
  else selectPhoto(files[0]);
}

for (const control of [pick, startPick]) control.addEventListener("click", () => input.click());
for (const control of [sample, startSample]) {
  control.addEventListener("click", () => {
    startOpen = false;
    selectPhoto(null);
  });
}
toolTabs.addEventListener("click", ({ target }) => {
  const tab = target.closest("button");
  if (tab) openTool(tab.dataset.tool);
});
openPhotos.addEventListener("click", () => {
  openTool("photo");
  pick.focus();
});
editorBack.addEventListener("click", () => {
  startOpen = true;
  syncEditorEntry();
  window.scrollTo(0, 0);
});

onFilesChosen(input, importFiles);

const startDrop = document.querySelector("#start-drop");
startDrop.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = pick.disabled ? "none" : "copy";
  if (!pick.disabled) startDrop.setAttribute("data-dragging", "");
});
startDrop.addEventListener("dragleave", (event) => {
  if (!startDrop.contains(event.relatedTarget)) startDrop.removeAttribute("data-dragging");
});
startDrop.addEventListener("drop", (event) => {
  event.preventDefault();
  startDrop.removeAttribute("data-dragging");
  if (event.dataTransfer.files.length) importFiles(Array.from(event.dataTransfer.files));
});
const outputChoices = ["purpose", "instagram-format", "post-size", "feed-format"];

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

modes.addEventListener("change", ({ target }) => {
  const output = chosenOutput();
  savedChoices.save("output", output);
  if (target.name !== "feed-format") {
    switchOutput(outputMode(output));
    return;
  }
  feedFormat = target.value;
  updateModeUI();
  if (photo?.image.naturalWidth && !framing.disabled) {
    showStatus("");
    syncFramingInputs();
    render();
  }
});
framing.addEventListener("change", changeLayout);
position.addEventListener("input", changeLayout);
storyTitle.addEventListener("input", changeLayout);
bundle.addEventListener("click", () => prepareCarousel());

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

window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  requestId += 1;
  invalidateOutput();
  releasePhoto();
  photoCoach.dispose();
});

restoreOutput();
updateModeUI();
photoCoach.refresh();
if (!context) document.querySelector("#start-message").textContent =
  t("このブラウザでは画像を処理できません。Safariなどで開いてください。");
