"use strict";

// The editor: load the chosen photo, show it in its format, and pass on every change of the controls.
const editorHeading = document.querySelector("#editor-heading");
const editorWorkspace = document.querySelector("#editor-workspace");
const canvas = document.querySelector("#preview");
const previewFrame = document.querySelector(".preview-frame");
const formatTool = document.querySelector("#tool-format");
const toolTabs = document.querySelector("#tool-tabs");
const emptyPreview = document.querySelector("#empty-preview");
const sourceSize = document.querySelector("#source-size");
const status = document.querySelector("#status");
const framing = document.querySelector("#framing");
const positionControls = document.querySelector("#position-controls");
const position = document.querySelector("#position");
const positionLabel = document.querySelector("#position-label");
const positionHint = document.querySelector("#position-hint");
const instagramOptions = document.querySelector("#instagram-options");
const postPhotos = document.querySelector("#post-photos");
const feedFormats = document.querySelector("#feed-formats");
const storyOptions = document.querySelector("#story-options");
const storyTitle = document.querySelector("#story-title");

const context = canvas.getContext("2d");
const example = { url: "sample.jpg" };
const secondExample = { url: "sample-second.jpg" };

let singleSource = null;
let standardFraming = defaultSingleFraming();
const takeFramings = new WeakMap();
const originalSettings = defaultFraming("contain");
let photo = null;
let requestId = 0;
let draftFrame = 0;
let settleTimer;

function defaultSingleFraming() {
  return { feed: new Map(), story: { ...defaultFraming("contain"), title: "" } };
}

function showStatus(message, error = false) {
  status.textContent = message;
  status.toggleAttribute("data-error", error);
  shotReview.showMessage(message, error);
}

function singleFraming(source = singleSource) {
  return takeFramings.get(source) ?? standardFraming;
}

function settings(source = singleSource) {
  if (mode === "carousel") return selectedEntry;
  if (mode === "story") return singleFraming(source).story;
  if (mode === "original") return originalSettings;
  const { feed } = singleFraming(source);
  if (!feed.has(feedFormat)) feed.set(feedFormat, defaultFraming("cover"));
  return feed.get(feedFormat);
}

function activeSource() {
  return mode === "carousel" ? selectedEntry?.source : singleSource;
}

function openTool(name) {
  for (const tab of toolTabs.children) {
    const active = tab.dataset.tool === name;
    tab.setAttribute("aria-pressed", String(active));
    document.querySelector(`#tool-${tab.dataset.tool}`).hidden = !active;
    if (active) showInRow(tab);
  }
  // The tools for faces and the background start to look when they open.
  if (photo?.image.naturalWidth && !canvas.hidden) photoAdjustments.refresh(activeSource(), photo.image);
  photoAdjustments.refreshObservation();
  photoAdvice.refresh();
}

function syncToolTabs() {
  const unavailable = { original: ["framing", "compare"], carousel: ["compare"] }[mode] ?? [];
  for (const tab of toolTabs.children) {
    tab.hidden = unavailable.includes(tab.dataset.tool);
    if (tab.hidden && tab.getAttribute("aria-pressed") === "true") openTool("format");
  }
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
  syncToolTabs();
  updateBundleButton();
}

function syncFramingInputs() {
  const config = settings();
  framing.querySelector(`[value="${config.fit}"]`).checked = true;
  position.value = String(config.position);
  if (mode === "story") storyTitle.value = config.title;
}

// Use another version of a photo everywhere, with the framing that was set for it.
function replaceSource(from, to) {
  if (singleSource === from) singleSource = to;
  for (const entry of entries) {
    if (entry.source !== from) continue;
    entry.source = to;
    invalidateCarousel();
  }
  if (takeFramings.has(from)) takeFramings.set(to, takeFramings.get(from));
  const shots = from.take?.shots;
  if (shots) shots[shots.indexOf(from)] = to;
  framingArea.carry(from, to);
}

// `keepsPicture` leaves the picture on the screen until the next one is drawn, for another version of the same photo.
async function loadActive(message = "", { keepsPicture = false } = {}) {
  syncEditorEntry();
  const source = activeSource();
  const isUsed = (item) => item === source || entries.some((entry) => entry.source === item);
  photoDetail.dropUnused(isUsed);
  photoRepair.dropUnused(isUsed);
  shotReview.show(source);
  const selection = ++requestId;
  invalidateOutput();
  releasePhoto();
  carouselDesign.refresh();
  framing.disabled = true;
  storyTitle.disabled = true;
  positionControls.hidden = true;
  canvas.hidden = !keepsPicture;
  emptyPreview.hidden = keepsPicture;
  sourceSize.hidden = true;
  photoAdjustments.refresh(null, null);
  if (mode === "original") document.querySelector("#output-size").textContent = t("JPEG · 寸法は写真を選んで確認");
  framingArea.refresh();
  photoComparison.refresh();
  photoAdvice.refresh();
  pictureView.refresh();

  if (!source || !context) {
    showStatus(message);
    return;
  }

  showStatus(keepsPicture ? message : t("写真を読み込んでいます。"));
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
    canvas.hidden = true;
    emptyPreview.hidden = false;
    pictureView.refresh();
    showStatus(t("写真を読み込めませんでした。別の写真か、JPEG形式の写真を選んでください。"), true);
  }
}

function selectPhoto(file, message = "", { cameraJPEG = false, take = null } = {}) {
  const source = file && { file, cameraJPEG, take };
  pictureView.closeComparison();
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

function updatePositionControls(sourceRatio, outputRatio, fit) {
  const wider = sourceRatio > outputRatio;
  positionControls.hidden = fit !== "cover" || Math.abs(sourceRatio - outputRatio) < 0.0001;
  positionLabel.textContent = wider ? t("枠の位置（左右）") : t("枠の位置（上下）");
  positionHint.textContent = wider ? t("左端から右端の間で枠を動かせます。") : t("上端から下端の間で枠を動かせます。");
}

function render({ isDraft = false } = {}) {
  cancelAnimationFrame(draftFrame);
  draftFrame = 0;
  clearTimeout(settleTimer);
  if (!photo?.image.naturalWidth || !context) return;
  invalidateOutput();
  const { image } = photo;
  const layout = selectedLayout();
  const config = settings();
  const ratio = layout.width / layout.height;
  const original = mode === "original";
  const source = activeSource();
  const preserveCameraJPEG = original && source.cameraJPEG && !photoAdjustments.isChanged(source)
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
    drawOutput(context, canvas, image, layout, config, { ...photoAdjustments.get(source), isDraft });
    shotReview.draw(canvas);
  }
  photoAdjustments.refresh(source, image);
  // A draft comes once per frame at most, however fast a control moves. The finished picture follows when it rests.
  if (isDraft) {
    settleTimer = setTimeout(render, 160);
    return;
  }
  framingArea.refresh();
  photoComparison.refresh();
  photoAdvice.refresh();
  pictureView.refresh();
  // Saving waits for a photo that is still being worked on. It is drawn again when it is ready.
  if (photoDetail.isWorking(source) || photoRepair.isWorking(source)) return;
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

// Use a framing from elsewhere, such as a suggestion, as if it had been set with the controls.
function changeFraming({ fit, position: place = position.valueAsNumber }) {
  framing.querySelector(`[value="${fit}"]`).checked = true;
  position.value = String(place);
  changeLayout();
}

// `isMoving` is for a slider, which sends changes faster than a large photo can be drawn.
function changePhotoAdjustments(isMoving = false) {
  if (entries.some(({ source }) => source === activeSource())) invalidateCarousel();
  showStatus("");
  if (!isMoving) {
    render();
    return;
  }
  if (!photo?.image.naturalWidth || !context) return;
  invalidateOutput();
  clearTimeout(settleTimer);
  photoAdjustments.refresh(activeSource(), photo.image);
  draftFrame ||= requestAnimationFrame(() => render({ isDraft: true }));
}

toolTabs.addEventListener("click", ({ target }) => {
  const tab = target.closest("button");
  if (tab) openTool(tab.dataset.tool);
});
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

window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  requestId += 1;
  invalidateOutput();
  releasePhoto();
  photoComparison.dispose();
});

restoreOutput();
updateModeUI();
framingArea.refresh();
photoComparison.refresh();
if (!context) document.querySelector("#start-message").textContent =
  t("このブラウザでは画像を処理できません。Safariなどで開いてください。");
