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
const settingsButton = document.querySelector("#camera-settings-open");
const activeTools = document.querySelector("#camera-active-tools");
const cameraTools = document.querySelector("#camera-tools");
const zoomTool = document.querySelector("#zoom-tool");
const timerTool = document.querySelector("#timer-tool");
const exposureTool = document.querySelector("#exposure-tool");
const exposure = document.querySelector("#exposure");
const exposureValue = document.querySelector("#exposure-value");
const resetExposure = document.querySelector("#reset-exposure");
const countdown = document.querySelector("#camera-countdown");
const cameraOptions = cameraSettings.options;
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

let frameRatio = 3 / 4;
const sampleWidth = 48;
const sampleHeight = 64;
const lightSample = document.createElement("canvas");
lightSample.width = sampleWidth;
lightSample.height = sampleHeight;
const lightContext = lightSample.getContext("2d", { willReadFrequently: true });
const messages = {
  idle: t("カメラを開始すると、構図と明るさのガイドが表示されます。"),
  ready: t("撮りたい位置でシャッターを押せます"),
  checking: t("位置と明るさを確認しています"),
  uncertain: t("グリッドを目安に構図を決めましょう"),
  right: t("カメラを少し右に向けましょう"),
  left: t("カメラを少し左に向けましょう"),
  up: t("カメラを少し上に向けましょう"),
  down: t("カメラを少し下に向けましょう"),
  closer: t("もう少し近づいてみましょう"),
  edge: t("枠の端にあります。少し引きましょう"),
  fullEdge: t("頭上と足元が入るよう引きましょう"),
  marked: t("目印を見ながら位置を決めましょう"),
  framed: t("主役が中央付近に入っています"),
  dark: t("暗めです。光のある方へ向けましょう"),
  backlit: t("中央が暗めです。光の向きを変えましょう"),
  bright: t("明るめです。光源を枠から外しましょう"),
};

const adviceIcons = {
  right: "right", left: "left", up: "up", down: "down", closer: "closer",
  edge: "wider", fullEdge: "wider", dark: "sun", backlit: "sun", bright: "sun",
};

// The same observations after the capture, when the camera can no longer be moved for this photo.
const shotNotes = {
  right: t("主役が右寄りです。撮り直すなら、カメラを少し右へ向けましょう。"),
  left: t("主役が左寄りです。撮り直すなら、カメラを少し左へ向けましょう。"),
  up: t("主役が上寄りです。撮り直すなら、カメラを少し上へ向けましょう。"),
  down: t("主役が下寄りです。撮り直すなら、カメラを少し下へ向けましょう。"),
  closer: t("主役が小さめです。撮り直すなら、もう少し近づきましょう。"),
  edge: t("主役が枠の端にあります。全体を残すなら、少し引いて撮り直しましょう。"),
  fullEdge: t("頭上か足元の余白が少なめです。撮り直すなら、少し引きましょう。"),
  framed: t("主役が中央付近に入っています。"),
  dark: t("暗めに写っています。撮り直すなら、光のある方へ向きを変えましょう。"),
  backlit: t("中央が周りより暗めです。撮り直すなら、主役に光が当たる向きを試しましょう。"),
  bright: t("明るい部分が広めです。撮り直すなら、光源を枠から外してみましょう。"),
};

let cameraSession = 0;
let cameraMission = null;
let cameraStream = null;
let lightTimer;
const controlsVisibleFor = 4000;
let controlsTimer;
let capturing = false;
let lastCue = "";
let shownCue = "";
let lastSubject = null;
let consecutive = 0;
let currentCrop;
let genre = "auto";
const intents = {};
let objectPoint = null;
let lastBoundary = null;
let boundaryFrames = 0;
let detecting = cameraOptions.detection;
let zoomLevel = 1;
let zoomChanged = false;
let countdownTimer = null;

function setAdvice(message, icon = "tip") {
  cameraAdvice.removeAttribute("data-guidance");
  if (advice.textContent !== message) advice.textContent = message;
  adviceIcon.setAttribute("href", `#icon-${icon}`);
}

// Framing guidance can be turned off. Camera progress and errors always stay visible.
function setGuidance(message, icon) {
  setAdvice(message, icon);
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
  lastCue = "";
  shownCue = "";
  lastSubject = null;
  consecutive = 0;
  lastBoundary = null;
  boundaryFrames = 0;
  showSubject(null);
  landscapeLine.hidden = true;
}

function updateDetection() {
  const usesGuideWithoutDetection = genre === "plush" || cameraMission?.genre === "auto";
  detectionStatus.hidden = usesGuideWithoutDetection;
  if (usesGuideWithoutDetection) {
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

function stopCamera(message = messages.idle) {
  cameraSession += 1;
  clearInterval(lightTimer);
  cancelCountdown();
  subjectDetector.close();
  nightPhoto.close();
  detectionStatus.hidden = true;
  cameraSetup.append(subjectMode);
  objectPicker.hidden = true;
  objectHelp.hidden = true;
  compositionTarget.hidden = true;
  currentCrop = null;
  setObjectPoint(null);
  if (cameraStream) {
    for (const track of cameraStream.getTracks()) track.stop();
    cameraStream = null;
  }
  video.pause();
  video.srcObject = null;
  zoomChanged = false;
  syncTools();
  capturing = false;
  resetGuidance();
  cameraStart.disabled = false;
  cameraStart.hidden = false;
  cameraStart.textContent = t("カメラを開始");
  modes.disabled = exporting;
  cameraStop.hidden = true;
  captureSize.hidden = true;
  setLiveCamera(false);
  shutter.disabled = true;
  shutter.hidden = true;
  grid.hidden = true;
  subjectFrame.hidden = true;
  placeholder.hidden = false;
  setAdvice(message);
}

function hideCameraControls() {
  clearTimeout(controlsTimer);
  cameraView.classList.add("controls-hidden");
  controlsToggle.setAttribute("aria-expanded", "false");
}

function showCameraControls() {
  clearTimeout(controlsTimer);
  cameraView.classList.remove("controls-hidden");
  controlsToggle.setAttribute("aria-expanded", "true");
  if (!cameraView.classList.contains("camera-live")) return;
  controlsTimer = setTimeout(() => {
    // Keep controls in place while keyboard focus is using them.
    const focused = document.activeElement;
    const keyboardFocus = focused.matches(":focus-visible")
      && [subjectMode, cameraTools, settingsButton, clearObjectMarker].some((control) => control.contains(focused));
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
  detectionOption.hidden = lightMission || genre === "plush";
  detectionDownload.textContent = lightMission ? t("光の向きは映像の明るさを使って案内します。")
    : genre === "plush" ? t("ぬい撮りではガイド線と手動の目印を使います。")
      : cameraOptions.detection ? objectModelNote : t("自動検出はオフです。詳細設定でオンにできます。");
}

function radioOption(name, value, text, checked) {
  const label = document.createElement("label");
  const option = document.createElement("input");
  option.type = "radio";
  option.name = name;
  option.value = value;
  option.checked = checked;
  const caption = document.createElement("span");
  caption.textContent = text;
  label.append(option, caption);
  return label;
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
  compositionTarget.style.setProperty("--target-x", `${(preset?.x ?? 0.5) * 100}%`);
  compositionTarget.style.setProperty("--target-y", `${(preset?.y ?? 0.5) * 100}%`);
}

function setObjectPoint(point) {
  objectPoint = point ? { x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) } : null;
  objectMarker.hidden = !point;
  clearObjectMarker.hidden = !point;
  if (!point) return;
  objectMarker.style.left = `${objectPoint.x * 100}%`;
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
    const cropKey = [...crop.map(Math.round), zoomLevel].join(",");
    if (currentCrop !== cropKey) {
      currentCrop = cropKey;
      subjectDetector.track(cropKey);
      setObjectPoint(null);
      resetGuidance();
    }
    lightContext.drawImage(video, ...crop, 0, 0, sampleWidth, sampleHeight);
    const pixels = lightContext.getImageData(0, 0, sampleWidth, sampleHeight).data;
    const lighting = lightingState(pixels, sampleWidth, sampleHeight);
    const now = performance.now();
    const lightMission = cameraMission?.genre === "auto";
    const canDetect = !lightMission && genre !== "plush" && cameraOptions.detection && lighting !== "dark" && !objectPoint;
    const intent = selectedIntent();
    const preset = compositionPresets[genre]?.[intent];
    let subject = null;
    if (genre === "landscape") {
      showLandscapeBoundary(canDetect ? horizontalBoundary(pixels, sampleWidth, sampleHeight) : null);
    } else if (canDetect) {
      subjectDetector.queue(now, crop);
      subject = subjectDetector.select(now, genre, intent);
      if (!subject && genre === "auto" && !subjectDetector.hasSubjects()) {
        subject = findSubject(pixels, sampleWidth, sampleHeight);
      }
    }
    const framing = objectPoint && genre === "object" ? "marked" : genreFramingCue(subject, genre, intent, preset);
    const needsMovement = !["uncertain", "framed", "guide", "marked"].includes(framing);
    const observed = lightMission || (lighting !== "ready" && !needsMovement) ? lighting
      : !preset && !cameraOptions.detection ? "ready" : framing;
    // Overall brightness is now the person's choice, so the camera's own level no longer describes the photo.
    const cue = exposure.valueAsNumber && ["dark", "bright"].includes(observed) ? "ready" : observed;
    const nearby = subject?.kind === lastSubject?.kind && nearbySubject(subject, lastSubject);
    if (cue !== lastCue || !nearby) {
      lastCue = cue;
      consecutive = 0;
    }
    if (!nearby) showSubject(null);
    const subjectDisappeared = !subject && lastSubject;
    lastSubject = subject;
    consecutive += 1;
    if (consecutive >= 2 || subjectDisappeared) {
      showSubject(subject);
      shownCue = cue;
      const message = cue === "uncertain" && !cameraOptions.grid ? "ready" : cue;
      setGuidance(cue === "guide" ? preset.guide : messages[message], adviceIcons[cue]);
    }
  } catch {
    resetGuidance();
    setGuidance(messages.ready);
  }
}

function showSubject(subject) {
  subjectFrame.hidden = !subject || !cameraOptions.frame;
  if (!subject) return;
  subjectFrame.style.left = `${subject.left * 100}%`;
  subjectFrame.style.top = `${subject.top * 100}%`;
  subjectFrame.style.width = `${subject.width * 100}%`;
  subjectFrame.style.height = `${subject.height * 100}%`;
  subjectFrame.dataset.label = { person: t("人物"), food: t("料理"), dish: t("食器"), phone: t("スマホ") }[subject.kind] ?? "";
}

function supportedZoomLevels() {
  const [track] = cameraStream?.getVideoTracks() ?? [];
  const { min, max } = track?.getCapabilities?.().zoom ?? {};
  return [0.5, 1, 2].filter((level) => level >= min && level <= max);
}

async function applyZoom(level) {
  const [track] = cameraStream.getVideoTracks();
  zoomLevel = level;
  zoomChanged = true;
  syncActiveTools();
  try {
    // New constraints replace the old ones, so keep the requested camera and resolution.
    await track.applyConstraints({ ...track.getConstraints(), advanced: [{ zoom: level }] });
  } catch {
    if (cameraStream?.getVideoTracks()[0] !== track || zoomLevel !== level) return;
    zoomLevel = track.getSettings().zoom ?? 1;
    for (const option of zoomTool.querySelectorAll("input")) option.checked = Number(option.value) === zoomLevel;
    syncActiveTools();
  }
}

function syncZoomTool() {
  const levels = supportedZoomLevels();
  const available = levels.length > 1;
  if (cameraStream) cameraSettings.showZoom(available);
  zoomTool.hidden = !available || !cameraOptions.zoom;
  if (!available) return;
  if (!cameraOptions.zoom) {
    if (zoomChanged && zoomLevel !== 1) applyZoom(1);
    zoomLevel = 1;
    return;
  }
  if (!levels.includes(zoomLevel)) zoomLevel = 1;
  zoomTool.querySelector(".options").replaceChildren(...levels.map((level) =>
    radioOption("zoom-level", String(level), `${level}×`, level === zoomLevel)));
  const [track] = cameraStream.getVideoTracks();
  if (track.getSettings().zoom !== zoomLevel) applyZoom(zoomLevel);
}

function timerSeconds() {
  return timerTool.hidden ? 0 : Number(timerTool.querySelector(":checked").value);
}

function exposureLabel() {
  const level = exposure.valueAsNumber;
  return level ? `${level > 0 ? "+" : "−"}${Math.abs(level).toFixed(1)}` : "0";
}

// Safari cannot change the camera's exposure. Scale display values instead: one step is about one stop.
function exposureFactor() {
  return 2 ** (exposure.valueAsNumber / 2.2);
}

function syncExposure() {
  const changed = exposure.valueAsNumber !== 0;
  exposureValue.value = exposureLabel();
  exposure.setAttribute("aria-valuetext", exposureLabel());
  resetExposure.disabled = !changed;
  video.style.filter = changed ? `brightness(${exposureFactor()})` : "";
  syncActiveTools();
}

// Match the preview's CSS brightness() without the canvas filter, which Safari lacks.
function applyExposure(drawing, { width, height }) {
  const factor = exposureFactor();
  if (factor === 1) return;
  // Color dodge divides by the inverse of the fill, and a black veil multiplies by what it leaves.
  const level = Math.round(255 * (1 - 1 / factor));
  drawing.save();
  drawing.globalCompositeOperation = factor > 1 ? "color-dodge" : "source-over";
  drawing.fillStyle = factor > 1 ? `rgb(${level}, ${level}, ${level})` : `rgba(0, 0, 0, ${1 - factor})`;
  drawing.fillRect(0, 0, width, height);
  drawing.restore();
}

// Tools hide with the other controls, so name the ones that still affect the next photo.
function syncActiveTools() {
  const seconds = timerSeconds();
  const active = [
    !zoomTool.hidden && zoomLevel !== 1 && `${zoomLevel}×`,
    cameraOptions.night && t("ナイトモード"),
    exposure.valueAsNumber !== 0 && t("明るさ {level}", { level: exposureLabel() }),
    seconds > 0 && t("{seconds}秒", { seconds }),
  ].filter(Boolean);
  activeTools.textContent = active.join(" · ");
  activeTools.hidden = !active.length;
}

function syncTools() {
  syncZoomTool();
  if (!cameraOptions.timer) timerTool.querySelector('[value="0"]').checked = true;
  timerTool.hidden = !cameraOptions.timer || !cameraStream;
  if (!cameraOptions.exposure) exposure.value = "0";
  exposureTool.hidden = !cameraOptions.exposure || !cameraStream;
  syncExposure();
}

function applyCameraOptions() {
  cameraView.classList.toggle("guidance-off", !cameraOptions.advice);
  syncDetectionOption();
  const detectionChanged = detecting !== cameraOptions.detection;
  detecting = cameraOptions.detection;
  if (cameraStop.hidden) return;
  syncTools();
  updateCaptureSize();
  if (detectionChanged) {
    resetGuidance();
    updateDetection();
  }
  checkFrame();
}

function setShutterLabel(label, counting) {
  shutter.querySelector("span").textContent = label;
  shutter.toggleAttribute("data-counting", counting);
}

function cancelCountdown() {
  clearTimeout(countdownTimer);
  countdownTimer = null;
  countdown.hidden = true;
  setShutterLabel(t("撮影する"), false);
}

function countDown(seconds) {
  if (seconds === 0) {
    cancelCountdown();
    takePhoto();
    return;
  }
  countdown.textContent = String(seconds);
  countdown.hidden = false;
  countdownTimer = setTimeout(() => countDown(seconds - 1), 1000);
}

function pressShutter() {
  const seconds = timerSeconds();
  if (countdownTimer !== null) {
    cancelCountdown();
  } else if (seconds) {
    if (cameraView.classList.contains("camera-live")) hideCameraControls();
    setShutterLabel(t("タイマーを止める"), true);
    countDown(seconds);
  } else {
    takePhoto();
  }
}

async function startCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setAdvice(t("この環境ではカメラを使えません。Safariのプレビューを開くか、写真を整える画面で既存の写真を選んでください。"));
    return;
  }

  const session = ++cameraSession;
  cameraStart.disabled = true;
  modes.disabled = true;
  cameraStart.textContent = t("カメラに接続中");
  setAdvice(t("カメラへのアクセスを許可してください。"));

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: mode === "original" ? 3840 : 1920 },
        height: { ideal: mode === "original" ? 2160 : 1080 },
        frameRate: { ideal: 24, max: 30 },
      },
    });
    if (session !== cameraSession) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    cameraStream = stream;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (session === cameraSession) stopCamera(t("カメラとの接続が切れました。もう一度開始できます。"));
      });
    }
    video.srcObject = stream;
    await video.play();
    if (session !== cameraSession) return;

    placeholder.hidden = true;
    cameraStart.hidden = true;
    cameraStop.hidden = false;
    setLiveCamera(true);
    updateCaptureSize();
    cameraAdvice.after(subjectMode);
    syncCompositionOptions();
    syncTools();
    updateDetection();
    setGuidance(t("映像を確認しています。"));
    checkFrame();
    (shutter.disabled ? cameraStop : shutter).focus({ preventScroll: true });
    lightTimer = setInterval(checkFrame, 280);
  } catch (error) {
    if (session !== cameraSession) return;
    const message = error.name === "NotAllowedError"
      ? t("カメラへのアクセスが許可されませんでした。設定を確認するか、既存の写真を選んでください。")
      : t("カメラを開始できませんでした。もう一度試すか、既存の写真を選んでください。");
    stopCamera(message);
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
  const preset = compositionPresets[genre]?.[selectedIntent()];
  if (shownCue === "guide" && preset) return t("構図の目安：{guide}。", { guide: preset.guide });
  return shotNotes[shownCue] ?? t("残したいものが枠に入っているか確認しましょう。");
}

async function takePhoto() {
  if (shutter.disabled || capturing) return;
  const session = cameraSession;
  const take = mode === "carousel" ? null : { mission: cameraMission, note: shotNote(), preview: null };
  capturing = true;
  shutter.disabled = true;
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
    applyExposure(drawing, capture);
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
    capturing = false;
    checkFrame();
    setAdvice(t("画像にできませんでした。映像が表示されてからもう一度押してください。"));
    return;
  }

  showView("editor");
  const loading = selectPhoto(blob, take ? "" : t("撮影した写真です。枠を確認してから保存できます。"), {
    cameraJPEG: mode === "original",
    take,
  });
  shotReview.open();
  await loading;
}

setAdvice(messages.idle);
retakeCancel.addEventListener("click", () => {
  showView("editor");
  shotReview.open();
});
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
    if (target === objectPicker || !target.closest("button")) showCameraControls();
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
  cancelCountdown();
  cameraSettings.open();
});
cameraSettings.onChange(applyCameraOptions);
cameraSettings.onClose(showCameraControls);
zoomTool.addEventListener("change", ({ target }) => applyZoom(Number(target.value)));
timerTool.addEventListener("change", () => {
  cancelCountdown();
  syncActiveTools();
});
exposure.addEventListener("input", () => {
  syncExposure();
  // A long drag has no click until it ends, so keep the slider in place meanwhile.
  showCameraControls();
});
resetExposure.addEventListener("click", () => {
  exposure.value = "0";
  exposure.focus({ preventScroll: true });
  syncExposure();
});
shutter.addEventListener("click", pressShutter);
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
  setGuidance(compositionPresets[genre]?.[selectedIntent()]?.guide ?? messages.checking);
  checkFrame();
});
objectPicker.addEventListener("click", (event) => {
  // A keyboard click has no pointer position, so start from the center.
  setObjectPoint(event.detail === 0 ? { x: 0.5, y: 0.5 } : pointWithin(objectPicker, event));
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
  setObjectPoint({ x: objectPoint.x + step.x, y: objectPoint.y + step.y });
});
clearObjectMarker.addEventListener("click", () => {
  setObjectPoint(null);
  objectPicker.focus({ preventScroll: true });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && !cameraView.hidden) stopCamera(t("カメラを停止しました。続けるには再開してください。"));
});
window.addEventListener("pagehide", () => stopCamera());

const savedSubject = savedChoices.get("subject");
checkSavedOption(subjectMode, "subject", savedSubject.genre);
genre = subjectMode.querySelector("[name=subject]:checked").value;
Object.assign(intents, savedSubject.intents);
syncCompositionOptions();
applyCameraOptions();

if (window.location.hash === "#camera") showView("camera");
