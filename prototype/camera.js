"use strict";

const cameraStart = document.querySelector("#camera-start");
const cameraStop = document.querySelector("#camera-stop");
const shutter = document.querySelector("#shutter");
const video = document.querySelector("#camera-video");
const grid = document.querySelector("#camera-grid");
const subjectFrame = document.querySelector("#subject-frame");
const placeholder = document.querySelector("#camera-placeholder");
const cameraAdvice = document.querySelector("#camera-advice");
const advice = cameraAdvice.querySelector("span");
const adviceIcon = cameraAdvice.querySelector("use");
const cameraHelp = document.querySelector("#camera-help");
const missionNote = document.querySelector("#camera-mission");
const retakeCancel = document.querySelector("#retake-cancel");
const cameraSetup = document.querySelector("#camera-setup");
const subjectMode = document.querySelector("#subject-mode");
const compositionOptions = document.querySelector("#composition-options");
const compositionIntents = document.querySelector("#composition-intents");
const compositionTarget = document.querySelector("#composition-target");
const landscapeLine = document.querySelector("#landscape-line");
const objectPicker = document.querySelector("#object-picker");
const objectMarker = document.querySelector("#object-marker");
const objectHelp = document.querySelector("#object-pick-help");
const clearObjectMarker = document.querySelector("#clear-object-marker");
const detectionOption = document.querySelector("#detection-option");
const detectionDownload = document.querySelector("#detection-download");
const detectionStatus = document.querySelector("#detection-status");
const objectModelNote = detectionDownload.textContent;
const cameraFrame = video.closest(".camera-frame");
const captureSize = document.querySelector("#camera-capture-size");
const cameraControls = cameraView.querySelector(".camera-controls");
const cameraHeading = cameraView.querySelector(".camera-heading");
const switchButton = document.querySelector("#camera-switch");
const settingsButton = document.querySelector("#camera-settings-open");
const quickTools = document.querySelector("#camera-quick-tools");
const toolControls = document.querySelector("#camera-tools");
const cameraOptions = cameraSettings.options;
const heldNotes = document.querySelectorAll(".camera-held");
const controlsToggle = document.querySelector("#camera-controls-toggle");
const cameraIntro = cameraView.querySelector(".camera-intro");
const mobileCamera = matchMedia("(max-width: 730px), (pointer: coarse) and (max-height: 560px)");
const cameraBackground = [document.querySelector(".site-header"), editMode.closest("nav"), modes];
const subjectDetector = createSubjectDetector({
  video,
  onStatus: showDetectionStatus,
  onUpdate: checkFrame,
});
const nightPhoto = createNightPhoto(video);
const nightLongestSide = 1920;
const subjectLabels = {
  person: t("人物"), food: t("料理"), dish: t("食器"), phone: t("スマホ"), animal: t("動物"), drink: t("飲み物"),
  plush: t("ぬい"), plant: t("植物"), vehicle: t("乗り物"), goods: t("小物"),
  main: t("主役"),
};

let frameRatio = 3 / 4;
const sampleWidth = 48;
const sampleHeight = 64;
const lightSample = document.createElement("canvas");
lightSample.width = sampleWidth;
lightSample.height = sampleHeight;
const lightContext = lightSample.getContext("2d", { willReadFrequently: true });

const openCameraKey = "ai-photo-coach-open-camera";
let cameraSession = 0;
let cameraMission = null;
let cameraStream = null;
let heldStream = null;
let streamIsOriginal = false;
let facing = "environment";
// The front camera's preview works like a mirror. Positions and the saved photo keep the camera's own left and right.
let mirrored = false;
let lightTimer;
const controlsVisibleFor = 4000;
let controlsTimer;
let capturing = false;
const advisor = createAdvisor();
const shakeMeter = createShakeMeter();
let shownCue = "";
let shownGuide = "";
let shownHelp = "";
let problemUntil = 0;
let lastSubject = null;
let subjectChecks = 0;
let currentCrop;
let genre = "auto";
const intents = {};
let objectPoint = null;
let lastBoundary = null;
let boundaryFrames = 0;
let detecting = cameraOptions.detection;

// Settings stay closed until the photo is ready, or their sheet would cover the editor.
function setCapturing(active) {
  capturing = active;
  settingsButton.disabled = active;
  switchButton.disabled = active;
}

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

// Routine detection notes stay readable for assistive technology without covering the live picture.
function showDetectionStatus(message, routine = false) {
  detectionStatus.textContent = message;
  detectionStatus.toggleAttribute("data-routine", routine);
}

function selectedIntent() {
  return compositionIntents.querySelector(":checked")?.value;
}

function resetGuidance() {
  advisor.clear();
  shakeMeter.clear();
  shownCue = "";
  shownGuide = "";
  shownHelp = "";
  problemUntil = 0;
  lastSubject = null;
  subjectChecks = 0;
  lastBoundary = null;
  boundaryFrames = 0;
  showSubject(null);
  landscapeLine.hidden = true;
}

function updateDetection() {
  const lightMission = cameraMission?.genre === "auto";
  detectionStatus.hidden = lightMission;
  if (lightMission) {
    subjectDetector.close();
  } else if (!cameraOptions.detection) {
    subjectDetector.close();
    showDetectionStatus(t("自動検出はオフです。枠を見ながら撮影できます。"), true);
  } else if (genre === "landscape") {
    subjectDetector.close();
    showDetectionStatus(t("長く水平に続く境目があるとき、点線で示します。"), true);
  } else {
    subjectDetector.start();
  }
}

function stopStream(stream) {
  for (const track of stream.getTracks()) track.stop();
}

function showHeldNote(message) {
  for (const note of heldNotes) {
    note.hidden = !message;
    note.querySelector("span").textContent = message;
    note.querySelector("button").hidden = !heldStream;
  }
}

function releaseHeldCamera(message = "") {
  if (heldStream) stopStream(heldStream);
  heldStream = null;
  showHeldNote(message);
}

// The held camera has the resolution of its format, so another format needs a new one.
function takeHeldStream() {
  const stream = heldStream;
  if (!stream) return null;
  if (streamIsOriginal !== (mode === "original")) {
    releaseHeldCamera();
    return null;
  }
  heldStream = null;
  showHeldNote("");
  return stream;
}

// With `hold`, a camera with a locked color keeps running, because a new stream would choose its own color.
function stopCamera(message = messages.idle, hold = false) {
  cameraSession += 1;
  clearInterval(lightTimer);
  cameraTools.cancelCountdown();
  subjectDetector.close();
  nightPhoto.close();
  detectionStatus.hidden = true;
  cameraSetup.append(subjectMode);
  objectPicker.hidden = true;
  objectHelp.hidden = true;
  compositionTarget.hidden = true;
  currentCrop = null;
  setObjectPoint(null);
  if (!hold) releaseHeldCamera();
  if (cameraStream) {
    if (hold && cameraTools.hold()) {
      heldStream = cameraStream;
      showHeldNote(t("色味を固定中です。カメラは動いたままです。"));
    } else {
      stopStream(cameraStream);
      showHeldNote("");
    }
    cameraStream = null;
  }
  video.pause();
  video.srcObject = null;
  cameraTools.sync(null);
  cameraLevel.sync(false);
  setCapturing(false);
  resetGuidance();
  cameraStart.disabled = false;
  cameraStart.hidden = false;
  cameraStart.textContent = t("カメラを開始");
  modes.disabled = exporting;
  cameraStop.hidden = true;
  switchButton.hidden = true;
  captureSize.hidden = true;
  setLiveCamera(false);
  shutter.disabled = true;
  shutter.hidden = true;
  grid.hidden = true;
  subjectFrame.hidden = true;
  placeholder.hidden = false;
  setAdvice(message);
  photoCheck.resume();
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

function setCameraMission(mission) {
  cameraMission = mission;
  missionNote.textContent = mission?.instruction ?? "";
  missionNote.hidden = !mission;
  syncDetectionOption();
}

function openPracticeCamera(genre, intent, mission = null, retaking = false) {
  // Tasks name a side of the picture, which a mirrored preview would swap.
  if (!retaking) facing = "environment";
  const subject = subjectMode.querySelector(`[value="${genre}"]`);
  subject.checked = true;
  subject.dispatchEvent(new Event("change", { bubbles: true }));
  if (intent) {
    const option = compositionIntents.querySelector(`[value="${intent}"]`);
    option.checked = true;
    option.dispatchEvent(new Event("change", { bubbles: true }));
  }
  showView("camera", { mission, retaking });
}

function frameCrop() {
  if (mode === "original") return [0, 0, video.videoWidth, video.videoHeight];
  return coverFrame(video.videoWidth, video.videoHeight, frameRatio);
}

function syncDetectionOption() {
  const lightMission = cameraMission?.genre === "auto";
  detectionOption.hidden = lightMission;
  detectionDownload.textContent = lightMission ? t("光の向きは映像の明るさを使って案内します。")
    : !cameraOptions.detection ? t("自動検出はオフです。詳細設定でオンにできます。")
      : genre === "plush" ? t("ぬいを探して枠で示します。違うものに枠が付いたら、ぬいをタップしてください。初回に配信元から約18 MBを取得し、映像は端末内で処理します。")
        : objectModelNote;
}

function syncCompositionOptions() {
  const choices = compositionPresets[genre];
  compositionOptions.hidden = !choices;
  const chosen = choices && (intents[genre] in choices ? intents[genre] : Object.keys(choices)[0]);
  compositionIntents.replaceChildren(...Object.entries(choices ?? {}).map(([value, { label }]) =>
    radioOption("composition", value, label, value === chosen)));
  const plush = genre === "plush";
  const { labels: [subjectLabel] } = subjectMode.querySelector("[name=subject]:checked");
  const subjectName = subjectLabel.textContent.trim();
  controlsToggle.querySelector("span").textContent = subjectName;
  controlsToggle.querySelector("use").setAttribute("href", subjectLabel.querySelector("use").getAttribute("href"));
  controlsToggle.setAttribute("aria-label", t("{subject}：撮影モードと構図の設定", { subject: subjectName }));
  syncDetectionOption();
  objectPicker.hidden = (genre !== "object" && !plush) || cameraStop.hidden;
  objectPicker.setAttribute("aria-label", plush ? t("ぬいの目印を置く") : t("モノ撮りの目印を置く"));
  objectHelp.hidden = objectPicker.hidden;
  syncCompositionTarget();
}

function syncCompositionTarget() {
  const intent = selectedIntent();
  const preset = compositionPresets[genre]?.[intent];
  compositionTarget.hidden = !preset || cameraStop.hidden;
  compositionTarget.dataset.guide = genre === "person" && intent === "full" ? "full" : "";
  compositionTarget.classList.toggle("target-x", preset?.x !== undefined);
  compositionTarget.classList.toggle("target-y", preset?.y !== undefined);
  compositionTarget.style.setProperty("--target-x", `${previewX(preset?.x ?? 0.5) * 100}%`);
  compositionTarget.style.setProperty("--target-y", `${(preset?.y ?? 0.5) * 100}%`);
}

// Convert between the picture and its preview, in either direction. `width` is for frames placed by their left edge.
function previewX(x, width = 0) {
  return mirrored ? 1 - x - width : x;
}

function setMirrored(value) {
  mirrored = value;
  cameraFrame.classList.toggle("mirrored", mirrored);
}

// Choose the subject by hand, or go back to finding it. Earlier results are about something else.
function setObjectPoint(point) {
  moveObjectPoint(point);
  objectMarker.hidden = !point;
  clearObjectMarker.hidden = !point;
  subjectDetector.track();
}

function moveObjectPoint(point) {
  objectPoint = point ? { x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) } : null;
  if (!point) return;
  objectMarker.style.left = `${previewX(objectPoint.x) * 100}%`;
  objectMarker.style.top = `${objectPoint.y * 100}%`;
}

function showLandscapeBoundary(candidate) {
  if (candidate === null || lastBoundary === null || Math.abs(candidate - lastBoundary) > 0.035) {
    boundaryFrames = 0;
  }
  lastBoundary = candidate;
  boundaryFrames += 1;
  landscapeLine.hidden = candidate === null || boundaryFrames < 2;
  if (!landscapeLine.hidden) landscapeLine.style.top = `${candidate * 100}%`;
}

// What to say while there is nothing to suggest.
function restingCue(scene) {
  if (cameraMission?.genre === "auto") return "ready";
  if (objectPoint && genre === "object" && !scene.subject) return "marked";
  if (scene.preset) return eyesOnLine(scene) ? "eyesSet" : "guide";
  if (!cameraOptions.detection) return "ready";
  if (!scene.subject) return cameraOptions.grid ? "uncertain" : "ready";
  if (needsFraming(scene)) return "ready";
  return subjectGuides[scene.subject.kind] ? "guide" : "framed";
}

// A mirrored preview shows the line on the other side from the one the composition names.
function liveGuide(preset) {
  return (mirrored && preset?.mirroredGuide) || preset?.guide;
}

function showCue({ cue, fixed }, resting, { preset, subject }) {
  shownCue = fixed ? resting : cue;
  // Keep the tip for one check without a subject, as long as the cue itself stays.
  shownGuide = shownCue === "guide" ? preset?.guide ?? subjectGuides[subject?.kind] ?? shownGuide : "";
  const suggestion = suggestionFor(cue, mirrored);
  if (shownGuide) shownHelp = preset?.help ?? subject?.kind ?? shownHelp;
  else shownHelp = suggestions[shownCue]?.help ?? "";
  if (fixed) setGuidance(suggestion.fixed);
  else if (suggestion) setGuidance(suggestion.live, suggestion.icon, shownHelp);
  else setGuidance((shownGuide && liveGuide(preset)) || shownGuide || messages[cue], "tip", shownHelp);
}

function currentSubject(now, intent, pixels) {
  const detected = objectPoint ? null : subjectDetector.select(now, genre, intent);
  if (detected) return detected;
  const outline = subjectDetector.currentOutline(now);
  if (outline) {
    // Follow the chosen subject, so the next frame is searched where it is now.
    if (objectPoint) moveObjectPoint(outline.point);
    const { left, top, width, height } = outline;
    return { left, top, width, height, kind: genre === "plush" ? "plush" : "main" };
  }
  // Until the outline model is ready, or without it, compare colors with the background.
  if (outline === null || genre !== "auto" || subjectDetector.hasSubjects()) return null;
  const distinct = findSubject(pixels, sampleWidth, sampleHeight);
  return distinct && { ...distinct, kind: "main" };
}

function checkFrame() {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
    shutter.disabled = true;
    return;
  }

  shutter.disabled = capturing;
  shutter.hidden = false;
  grid.hidden = !cameraOptions.grid;
  if (capturing) return;
  if (!lightContext) {
    setGuidance(messages.ready);
    return;
  }

  try {
    const crop = frameCrop();
    // Zooming changes the picture inside the same crop, so earlier candidates no longer apply.
    const cropKey = [...crop.map(Math.round), cameraTools.zoomLevel()].join(",");
    if (currentCrop !== cropKey) {
      currentCrop = cropKey;
      setObjectPoint(null);
      resetGuidance();
    }
    lightContext.drawImage(video, ...crop, 0, 0, sampleWidth, sampleHeight);
    const pixels = lightContext.getImageData(0, 0, sampleWidth, sampleHeight).data;
    const light = measureLight(pixels, sampleWidth, sampleHeight);
    const now = performance.now();
    const lightMission = cameraMission?.genre === "auto";
    const canDetect = !lightMission && cameraOptions.detection && light.mean >= 54;
    const intent = selectedIntent();
    const preset = compositionPresets[genre]?.[intent];
    const findsFaces = genre === "person" || genre === "auto";
    let subject = null;
    let faces = [];
    if (genre === "landscape") {
      showLandscapeBoundary(canDetect ? horizontalBoundary(pixels, sampleWidth, sampleHeight) : null);
    } else if (canDetect) {
      subjectDetector.queue(now, crop, {
        findsFaces, findsFood: genre === "food", findsPlush: genre === "plush", outline: outlineRequest(genre, objectPoint),
      });
      subject = currentSubject(now, intent, pixels);
      if (findsFaces && (!subject || subject.kind === "person")) faces = mainFaces(subjectDetector.currentFaces(now));
    }
    const nearby = subject?.kind === lastSubject?.kind && nearbySubject(subject, lastSubject);
    subjectChecks = nearby ? subjectChecks + 1 : 1;
    subject = steadySubject(lastSubject, subject);
    lastSubject = subject;
    showSubject(subjectChecks >= 2 ? subject : null);

    shakeMeter.add(pixels, sampleWidth, sampleHeight, now);
    const scene = {
      genre, intent, preset, subject, faces, light,
      comparison: subject && measureSubject(pixels, sampleWidth, sampleHeight, subject),
      sides: subject ? subjectDetector.currentSides(now, subject) : undefined,
      tilt: cameraLevel.tilt(),
      shake: shakeMeter.level(),
      exposureChanged: cameraTools.exposureChanged(),
      lightOnly: lightMission,
    };
    if (subject && needsOutline(scene)) subjectDetector.compare(now, crop, subject);
    const resting = restingCue(scene);
    const advised = advisor.next(scene, resting, now);
    if (advised && now >= problemUntil) showCue(advised, resting, scene);
  } catch {
    resetGuidance();
    setGuidance(messages.ready);
  }
}

function showSubject(subject) {
  subjectFrame.hidden = !subject || !cameraOptions.frame;
  // The frame takes the place of the marker while it follows the chosen subject.
  objectMarker.hidden = !objectPoint || !subjectFrame.hidden;
  if (!subject) return;
  subjectFrame.style.left = `${previewX(subject.left, subject.width) * 100}%`;
  subjectFrame.style.top = `${subject.top * 100}%`;
  subjectFrame.style.width = `${subject.width * 100}%`;
  subjectFrame.style.height = `${subject.height * 100}%`;
  subjectFrame.dataset.label = subject.people > 1 ? t("グループ") : subjectLabels[subject.kind] ?? "";
}

function applyCameraOptions() {
  cameraView.classList.toggle("guidance-off", !cameraOptions.advice);
  syncDetectionOption();
  const detectionChanged = detecting !== cameraOptions.detection;
  detecting = cameraOptions.detection;
  if (cameraStop.hidden) return;
  cameraTools.sync(cameraStream);
  cameraLevel.sync(true);
  updateCaptureSize();
  if (detectionChanged) {
    resetGuidance();
    updateDetection();
  }
  checkFrame();
}

function pressShutter() {
  const seconds = cameraTools.timerSeconds();
  if (cameraTools.isCounting()) {
    cameraTools.cancelCountdown();
  } else if (seconds) {
    hideCameraControls();
    cameraTools.startCountdown(seconds, takePhoto);
  } else {
    takePhoto();
  }
}

// On phones the advice sits below the settings, so bring the reason into view.
function showCameraProblem(message) {
  setAdvice(message);
  cameraAdvice.scrollIntoView({ block: "center" });
}

// Open the camera and show its picture. Returns false when something else has replaced this attempt.
async function connectCamera(session) {
  const stream = takeHeldStream() ?? await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: facing },
      width: { ideal: mode === "original" ? 4032 : 1920 },
      height: { ideal: mode === "original" ? 3024 : 1080 },
      frameRate: { ideal: 24, max: 30 },
    },
  });
  if (session !== cameraSession) {
    stopStream(stream);
    return false;
  }
  cameraStream = stream;
  streamIsOriginal = mode === "original";
  for (const track of stream.getVideoTracks()) {
    track.onended = () => {
      if (stream === cameraStream) stopCamera(t("カメラとの接続が切れました。もう一度開始できます。"));
      else if (stream === heldStream) releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
    };
  }
  setMirrored(stream.getVideoTracks()[0].getSettings().facingMode === "user");
  video.srcObject = stream;
  await video.play();
  return session === cameraSession;
}

function guideCamera() {
  updateCaptureSize();
  syncCompositionOptions();
  cameraTools.sync(cameraStream);
  cameraLevel.sync(true);
  syncCameraSwitch();
  updateDetection();
  setGuidance(t("映像を確認しています。"));
  checkFrame();
  lightTimer = setInterval(checkFrame, 280);
}

// Offer the other camera only where the browser says which way this one faces and there is another.
async function syncCameraSwitch() {
  const stream = cameraStream;
  switchButton.querySelector("span").textContent = mirrored ? t("背面カメラに切り替える") : t("前面カメラに切り替える");
  if (!stream.getVideoTracks()[0].getSettings().facingMode) return;
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  if (stream !== cameraStream) return;
  switchButton.hidden = devices.filter(({ kind }) => kind === "videoinput").length < 2;
}

// Stop the camera but leave the camera screen as it is, for connecting again soon.
function disconnectCamera(message) {
  cameraSession += 1;
  clearInterval(lightTimer);
  cameraTools.cancelCountdown();
  shutter.disabled = true;
  switchButton.disabled = true;
  if (cameraStream) stopStream(cameraStream);
  cameraStream = null;
  video.srcObject = null;
  currentCrop = null;
  setObjectPoint(null);
  resetGuidance();
  advisor.restart();
  setAdvice(message);
}

// Phones run one camera at a time, so the running one stops first.
async function switchCamera() {
  if (capturing || !cameraStream) return;
  const previous = facing;
  facing = mirrored ? "environment" : "user";
  cameraTools.resetZoom();
  disconnectCamera(t("カメラを切り替えています。"));
  const session = cameraSession;
  try {
    if (!await connectCamera(session)) return;
    switchButton.disabled = false;
    guideCamera();
    switchButton.focus({ preventScroll: true });
  } catch {
    if (session !== cameraSession) return;
    facing = previous;
    stopCamera();
    showCameraProblem(t("カメラを切り替えられませんでした。もう一度開始できます。"));
  }
}

// The browser may drop the page while another app is open. Remember which camera to open again when it reloads.
function rememberOpenCamera() {
  try {
    sessionStorage.setItem(openCameraKey, facing);
  } catch {
    // Without storage, the camera still comes back as long as the page stays in memory.
  }
}

function takeOpenCamera() {
  try {
    const remembered = sessionStorage.getItem(openCameraKey);
    sessionStorage.removeItem(openCameraKey);
    return remembered;
  } catch {
    return null;
  }
}

// Another app may need the camera, and the picture is of no use meanwhile. Only the screen stays.
function leaveCamera() {
  rememberOpenCamera();
  nightPhoto.close();
  subjectDetector.close();
  setCapturing(false);
  disconnectCamera(t("カメラを再開しています。"));
  // The light and the color lock belong to the stopped camera. Zoom, timer and brightness stay as chosen.
  cameraTools.sync(null);
  cameraLevel.sync(false);
}

async function returnToCamera() {
  const remembered = takeOpenCamera();
  if (cameraStop.hidden) {
    if (!remembered) return;
    // The page was reloaded, so open the camera screen again without the splash in front.
    closeSplash();
    facing = remembered === "user" ? "user" : "environment";
    showView("camera");
    startCamera();
    return;
  }
  const session = ++cameraSession;
  try {
    if (!await connectCamera(session)) return;
    switchButton.disabled = false;
    guideCamera();
  } catch (error) {
    if (session === cameraSession) failToStart(error);
  }
}

function failToStart(error) {
  stopCamera();
  showCameraProblem(error.name === "NotAllowedError"
    ? t("カメラへのアクセスが許可されませんでした。設定を確認するか、既存の写真を選んでください。")
    : t("カメラを開始できませんでした。もう一度試すか、既存の写真を選んでください。"));
}

async function startCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showCameraProblem(t("この環境ではカメラを使えません。Safariのプレビューを開くか、写真を整える画面で既存の写真を選んでください。"));
    return;
  }

  const session = ++cameraSession;
  photoCheck.pause();
  advisor.restart();
  cameraStart.disabled = true;
  modes.disabled = true;
  cameraStart.textContent = t("カメラに接続中");
  setAdvice(t("カメラへのアクセスを許可してください。"));

  try {
    // Ask for the tilt first, while the tap still counts as one.
    await cameraLevel.allow();
    if (session !== cameraSession) return;
    if (!await connectCamera(session)) return;

    placeholder.hidden = true;
    cameraStart.hidden = true;
    cameraStop.hidden = false;
    setLiveCamera(true);
    cameraAdvice.after(subjectMode);
    guideCamera();
    (shutter.disabled ? cameraStop : shutter).focus({ preventScroll: true });
  } catch (error) {
    if (session === cameraSession) failToStart(error);
  }
}

// Merging needs several frames in memory, so night photos have a smaller limit.
function captureDimensions(width, height) {
  const size = mode === "original" ? originalDimensions(width, height)
    : { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  return cameraOptions.night ? limitedSize(size.width, size.height, nightLongestSide) : size;
}

function updateCaptureSize() {
  if (!cameraStream || !video.videoWidth || !video.videoHeight) return;
  captureSize.hidden = false;
  if (mode !== "original") {
    captureSize.textContent = selectedLayout().ratio;
    return;
  }
  setCameraRatio(video.videoWidth / video.videoHeight);
  const size = captureDimensions(video.videoWidth, video.videoHeight);
  captureSize.textContent = `${size.width} × ${size.height} px`;
}

async function captureThumbnail(capture) {
  const thumb = document.createElement("canvas");
  Object.assign(thumb, limitedSize(capture.width, capture.height, 420));
  try {
    thumb.getContext("2d", { alpha: false }).drawImage(capture, 0, 0, thumb.width, thumb.height);
    return await encodeJPEG(thumb, 0.86);
  } catch {
    return null;
  } finally {
    thumb.width = thumb.height = 0;
  }
}

function shotNote() {
  if (cameraMission) return cameraMission.review;
  if (shownGuide) return t("構図の目安：{guide}。", { guide: shownGuide });
  return suggestionFor(shownCue, mirrored)?.after ?? shotNotes[shownCue] ?? t("残したいものが枠に入っているか確認しましょう。");
}

// What the camera was set to, for looking at the saved photo once more.
function shotContext() {
  const usesDetection = cameraOptions.detection && cameraMission?.genre !== "auto" && !["plush", "landscape"].includes(genre);
  const tilt = cameraLevel.tilt();
  return {
    // The level measures the preview, so a photo that is not mirrored leans the other way.
    genre, intent: selectedIntent(), tilt: mirrored && tilt !== null ? -tilt : tilt, mirrored, exposureChanged: cameraTools.exposureChanged(),
    findsSubjects: usesDetection, point: objectPoint, guided: true,
  };
}

async function takePhoto() {
  if (shutter.disabled || capturing) return;
  const session = cameraSession;
  const take = mode === "carousel" ? null : {
    mission: cameraMission, note: shotNote(), cue: shownCue, help: cameraMission ? "" : shownHelp, preview: null,
    context: shotContext(), previous: retakeCancel.hidden ? null : singleSource,
  };
  // Merging takes a moment, so keep the brightness the person saw when pressing the shutter.
  const exposure = cameraTools.exposureFactor();
  setCapturing(true);
  shutter.disabled = true;
  hideCameraControls();
  const night = cameraOptions.night;
  setAdvice(night ? t("そのまま動かさないでください。") : t("撮った画像を準備しています。"));

  const capture = document.createElement("canvas");
  const crop = frameCrop();
  const size = captureDimensions(crop[2], crop[3]);
  capture.width = size.width;
  capture.height = size.height;

  let blob = null;
  try {
    const drawing = capture.getContext("2d", { alpha: false, willReadFrequently: night });
    if (night) {
      await nightPhoto.capture(drawing, crop, {
        isCurrent: () => session === cameraSession,
        onMerge: () => setAdvice(t("写真を重ねています。")),
      });
      if (session !== cameraSession) return;
    } else {
      drawing.drawImage(video, ...crop, 0, 0, capture.width, capture.height);
    }
    cameraTools.applyExposure(drawing, capture, exposure);
    blob = await encodeJPEG(capture, mode === "original" ? 0.97 : 0.94);
    if (session === cameraSession && take) take.preview = await captureThumbnail(capture);
  } catch {
    // A stopped stream may no longer provide the frame the user saw.
  } finally {
    capture.width = 0;
    capture.height = 0;
  }

  if (session !== cameraSession) return;
  if (!blob) {
    setCapturing(false);
    checkFrame();
    setAdvice(t("画像にできませんでした。映像が表示されてからもう一度押してください。"));
    // The next check would replace the reason before anyone can read it.
    problemUntil = performance.now() + 4000;
    return;
  }

  if (take?.context.findsSubjects) take.context.handover = subjectDetector.release();
  showView("editor", { holdCamera: true });
  const loading = selectPhoto(blob, take ? "" : t("撮影した写真です。枠を確認してから保存できます。"), {
    cameraJPEG: mode === "original",
    take,
  });
  shotReview.open();
  await loading;
}

setAdvice(messages.idle);
retakeCancel.addEventListener("click", () => {
  showView("editor", { holdCamera: true });
  shotReview.open();
});
for (const note of heldNotes) {
  note.querySelector("button").addEventListener("click", () => {
    releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
    note.closest("[aria-labelledby]").querySelector("h1, h2").focus();
  });
}
cameraStart.addEventListener("click", startCamera);
cameraStop.addEventListener("click", () => {
  stopCamera(t("カメラを停止しました。"));
  cameraStart.focus();
});
modes.addEventListener("change", () => {
  if (!cameraView.hidden && cameraStop.hidden) syncCameraFormat();
});
video.addEventListener("resize", updateCaptureSize);
window.addEventListener("resize", updateCaptureSize);
mobileCamera.addEventListener("change", () => {
  if (cameraStop.hidden) return;
  setLiveCamera(true);
  updateCaptureSize();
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
cameraView.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && cameraView.classList.contains("camera-live")) cameraStop.click();
});
settingsButton.addEventListener("click", () => {
  cameraTools.cancelCountdown();
  cameraSettings.open();
});
cameraSettings.onChange(applyCameraOptions);
cameraSettings.onClose(showCameraControls);
shutter.addEventListener("click", pressShutter);
switchButton.addEventListener("click", switchCamera);
subjectMode.addEventListener("change", ({ target, isTrusted }) => {
  if (target.name === "composition") {
    intents[genre] = target.value;
    syncCompositionTarget();
  } else {
    genre = target.value;
    setObjectPoint(null);
    syncCompositionOptions();
  }
  // Practice tasks set the subject from a script. Remember only what the person picked.
  if (isTrusted) savedChoices.save("subject", { genre, intents });
  if (cameraMission && (cameraMission.genre !== genre || (cameraMission.intent && cameraMission.intent !== selectedIntent()))) {
    setCameraMission(null);
  }
  if (cameraStop.hidden) return;
  if (target.name !== "composition") updateDetection();
  resetGuidance();
  advisor.restart();
  const chosen = compositionPresets[genre]?.[selectedIntent()];
  setGuidance(liveGuide(chosen) ?? messages.checking, "tip", chosen?.help);
  checkFrame();
});
objectPicker.addEventListener("click", (event) => {
  // A keyboard click has no pointer position, so start from the center.
  const { x, y } = event.detail === 0 ? { x: 0.5, y: 0.5 } : pointWithin(objectPicker, event);
  setObjectPoint({ x: previewX(x), y });
  resetGuidance();
  if (genre === "object") setGuidance(messages.marked);
});
objectPicker.addEventListener("keydown", (event) => {
  if (event.key === "Delete") {
    setObjectPoint(null);
    return;
  }
  const step = arrowSteps[event.key];
  if (!step || !objectPoint) return;
  event.preventDefault();
  setObjectPoint({ x: previewX(previewX(objectPoint.x) + step.x), y: objectPoint.y + step.y });
});
clearObjectMarker.addEventListener("click", () => {
  setObjectPoint(null);
  objectPicker.focus({ preventScroll: true });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && heldStream) releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
  if (!document.hidden) returnToCamera();
  else if (!cameraStop.hidden) leaveCamera();
  else if (!cameraView.hidden) stopCamera(t("カメラを停止しました。続けるには再開してください。"));
});
window.addEventListener("pagehide", () => stopCamera());

const savedSubject = savedChoices.get("subject");
checkSavedOption(subjectMode, "subject", savedSubject.genre);
genre = subjectMode.querySelector("[name=subject]:checked").value;
Object.assign(intents, savedSubject.intents);
syncCompositionOptions();
applyCameraOptions();

if (window.location.hash === "#camera") showView("camera");
if (!document.hidden) returnToCamera();
