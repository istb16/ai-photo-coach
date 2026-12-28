"use strict";

// The camera screen itself: what it says, which controls show, and the shape of the picture.
const cameraStart = document.querySelector("#camera-start");
const cameraStop = document.querySelector("#camera-stop");
const shutter = document.querySelector("#shutter");
const video = document.querySelector("#camera-video");
const cameraAdvice = document.querySelector("#camera-advice");
const advice = cameraAdvice.querySelector("span");
const adviceIcon = cameraAdvice.querySelector("use");
const cameraHelp = document.querySelector("#camera-help");
const subjectMode = document.querySelector("#subject-mode");
const objectPicker = document.querySelector("#object-picker");
const clearObjectMarker = document.querySelector("#clear-object-marker");
const detectionStatus = document.querySelector("#detection-status");
const cameraFrame = video.closest(".camera-frame");
const captureSize = document.querySelector("#camera-capture-size");
const switchButton = document.querySelector("#camera-switch");
const settingsButton = document.querySelector("#camera-settings-open");
const quickTools = document.querySelector("#camera-quick-tools");
const toolControls = document.querySelector("#camera-tools");
const controlsToggle = document.querySelector("#camera-controls-toggle");
const cameraControls = cameraView.querySelector(".camera-controls");
const cameraHeading = cameraView.querySelector(".camera-heading");
const cameraIntro = cameraView.querySelector(".camera-intro");
const cameraOptions = cameraSettings.options;
const mobileCamera = matchMedia("(max-width: 730px), (pointer: coarse) and (max-height: 560px)");
const cameraBackground = [document.querySelector(".site-header"), editMode.closest("nav"), modes];
const controlsVisibleFor = 4000;
let controlsTimer;
let frameRatio = 3 / 4;
// The front camera's preview works like a mirror. Positions and the saved photo keep the camera's own left and right.
let mirrored = false;

function setAdvice(message, icon = "tip") {
  cameraAdvice.removeAttribute("data-guidance");
  if (advice.textContent !== message) advice.textContent = message;
  adviceIcon.setAttribute("href", `#icon-${icon}`);
  pointToHelp(cameraHelp, "");
}

// Framing guidance can be turned off. Camera progress and errors always stay visible.
function setGuidance(message, icon, help) {
  setAdvice(message, icon);
  pointToHelp(cameraHelp, help);
  cameraAdvice.toggleAttribute("data-guidance", true);
}

// On phones the advice sits below the settings, so bring the reason into view.
function showCameraProblem(message) {
  setAdvice(message);
  cameraAdvice.scrollIntoView({ block: "center" });
}

// Routine detection notes stay readable for assistive technology without covering the live picture.
function showDetectionStatus(message, routine = false) {
  detectionStatus.textContent = message;
  detectionStatus.toggleAttribute("data-routine", routine);
}

function hideCameraControls() {
  if (!cameraView.classList.contains("camera-live")) return;
  clearTimeout(controlsTimer);
  cameraView.classList.add("controls-hidden");
  cameraTools.closeExposure();
  controlsToggle.setAttribute("aria-expanded", "false");
}

function showCameraControls() {
  // Progress messages use the same place until the photo is ready.
  if (capturing) return;
  clearTimeout(controlsTimer);
  cameraView.classList.remove("controls-hidden");
  controlsToggle.setAttribute("aria-expanded", "true");
  if (!cameraView.classList.contains("camera-live")) return;
  controlsTimer = setTimeout(() => {
    // Keep controls in place while keyboard focus is using them.
    const focused = document.activeElement;
    const keyboardFocus = focused.matches(":focus-visible")
      && [subjectMode, toolControls, quickTools, clearObjectMarker].some((control) => control.contains(focused));
    if (keyboardFocus || cameraSettings.isOpen()) showCameraControls();
    else hideCameraControls();
  }, controlsVisibleFor);
}

function setLiveCamera(live) {
  const fullscreen = live && mobileCamera.matches;
  cameraView.classList.toggle("camera-live", fullscreen);
  for (const element of cameraBackground) element.inert = fullscreen;
  showCameraControls();
  if (fullscreen) {
    cameraView.setAttribute("role", "dialog");
    cameraView.setAttribute("aria-modal", "true");
  } else {
    cameraView.removeAttribute("role");
    cameraView.removeAttribute("aria-modal");
  }
}

function setCameraRatio(ratio) {
  frameRatio = ratio;
  cameraFrame.style.aspectRatio = String(ratio);
  cameraView.style.setProperty("--capture-ratio", String(ratio));
}

function syncCameraFormat() {
  cameraView.classList.toggle("original-camera", mode === "original");
  cameraView.classList.toggle("story-camera", mode === "story");
  cameraIntro.textContent = mode === "original"
    ? t("通常の写真は映像全体を保存します。横長で撮るには、端末を横に構えてください。")
    : t("枠を見ながら、好きなタイミングで撮影できます。");
  setCameraRatio(mode === "original" ? 4 / 3 : selectedOutputRatio());
  video.setAttribute("aria-label", mode === "original" ? t("映像全体を撮影する範囲") : t("{ratio}で撮影する範囲", { ratio: selectedLayout().ratio }));
}

// Convert between the picture and its preview, in either direction. `width` is for frames placed by their left edge.
function previewX(x, width = 0) {
  return mirrored ? 1 - x - width : x;
}

function setMirrored(value) {
  mirrored = value;
  cameraFrame.classList.toggle("mirrored", mirrored);
}

setAdvice(messages.idle);
modes.addEventListener("change", () => {
  if (!cameraView.hidden && cameraStop.hidden) syncCameraFormat();
});
controlsToggle.addEventListener("click", () => {
  if (cameraView.classList.contains("controls-hidden")) showCameraControls();
  else hideCameraControls();
});
cameraView.addEventListener("click", ({ target }) => {
  if (!cameraView.classList.contains("camera-live") || controlsToggle.contains(target)) return;
  if (cameraView.classList.contains("controls-hidden")) {
    if (target === objectPicker || !target.closest("button, a")) showCameraControls();
  } else if (target === objectPicker || cameraControls.contains(target) || cameraHeading.contains(target)) {
    showCameraControls();
  } else {
    hideCameraControls();
  }
});
cameraSettings.onClose(showCameraControls);
