"use strict";

const editorView = document.querySelector("#editor-view");
const cameraView = document.querySelector("#camera-view");
const practiceView = document.querySelector("#practice-view");
const receiptView = document.querySelector("#receipt-view");
const editMode = document.querySelector("#edit-mode");
const cameraMode = document.querySelector("#camera-mode");
const practiceMode = document.querySelector("#practice-mode");
const receiptMode = document.querySelector("#receipt-mode");
const cameraStart = document.querySelector("#camera-start");
const cameraStop = document.querySelector("#camera-stop");
const shutter = document.querySelector("#shutter");
const video = document.querySelector("#camera-video");
const grid = document.querySelector("#camera-grid");
const subjectFrame = document.querySelector("#subject-frame");
const placeholder = document.querySelector("#camera-placeholder");
const advice = document.querySelector("#camera-advice");
const missionNote = document.querySelector("#camera-mission");
const missionCancel = document.querySelector("#mission-cancel");
const cameraSetup = document.querySelector("#camera-setup");
const subjectMode = document.querySelector("#subject-mode");
const compositionOptions = document.querySelector("#composition-options");
const compositionIntent = document.querySelector("#composition-intent");
const compositionTarget = document.querySelector("#composition-target");
const landscapeLine = document.querySelector("#landscape-line");
const objectPicker = document.querySelector("#object-picker");
const objectMarker = document.querySelector("#object-marker");
const objectHelp = document.querySelector("#object-pick-help");
const clearObjectMarker = document.querySelector("#clear-object-marker");
const detectionEnabled = document.querySelector("#detection-enabled");
const detectionOption = detectionEnabled.closest("label");
const detectionDownload = document.querySelector("#detection-download");
const detectionStatus = document.querySelector("#detection-status");
const objectModelNote = detectionDownload.textContent;
const cameraFrame = video.closest(".camera-frame");
const cropGuide = document.querySelector("#camera-crop");
const captureSize = document.querySelector("#camera-capture-size");
const cameraControls = cameraView.querySelector(".camera-controls");
const cameraHeading = cameraView.querySelector(".camera-heading");
const controlsToggle = document.querySelector("#camera-controls-toggle");
const cameraIntro = cameraView.querySelector(".camera-intro");
const mobileCamera = matchMedia("(max-width: 730px), (pointer: coarse) and (max-height: 560px)");
const cameraBackground = [document.querySelector(".site-header"), editMode.closest("nav"), modes];
const detectionFrame = document.createElement("canvas");
const detectorSize = 416;
detectionFrame.width = detectorSize;
detectionFrame.height = detectorSize;
const detectionContext = detectionFrame.getContext("2d", { willReadFrequently: true });

let frameRatio = 3 / 4;
const sampleWidth = 48;
const sampleHeight = 64;
const lightSample = document.createElement("canvas");
lightSample.width = sampleWidth;
lightSample.height = sampleHeight;
const lightContext = lightSample.getContext("2d", { willReadFrequently: true });
const messages = {
  idle: "カメラを開始すると、構図と明るさのガイドが表示されます。",
  ready: "枠を見ながら、撮りたい位置でシャッターを押してください。",
  checking: "位置と明るさを確認しています。好きなタイミングで撮影できます。",
  uncertain: "主役の候補を絞れません。グリッドを目安に構図を調整できます。",
  right: "カメラを少し右に向けてください。",
  left: "カメラを少し左に向けてください。",
  up: "カメラを少し上に向けてください。",
  down: "カメラを少し下に向けてください。",
  closer: "被写体が小さめに写っています。もう少し近づいてみてください。",
  edge: "被写体が枠の端にあります。全体を残すなら、少し引いてみてください。",
  fullEdge: "人物が枠の上下端に近づいています。頭上と足元が入るよう、少し引いてみてください。",
  marked: "目印は画面上に固定されます。枠を見ながら撮りたい位置を決めてください。",
  framed: "被写体が枠の中央付近に入っています。撮りたい位置でシャッターを押してください。",
  dark: "画面が暗めです。光のある方に向きを変えてみてください。",
  backlit: "画面の中央が周りより暗めです。見せたいものに光が当たる向きも試してみてください。",
  bright: "画面に明るい部分が広く写っています。光源が枠から外れる角度も試してみてください。",
};

let cameraSession = 0;
let cameraMission = null;
let cameraStream = null;
let lightTimer;
const controlsVisibleFor = 4000;
let controlsTimer;
let choosingIntent = false;
let capturing = false;
let lastCue = "";
let lastSubject = null;
let consecutive = 0;
let detector = null;
let detectorReady = false;
let detectionBusy = false;
let lastSentFrame = -Infinity;
let receivedAt = -Infinity;
let frameSentAt = -Infinity;
let requestedCrop;
let currentCrop;
let detectedSubjects = [];
let detectorTimeout;
let genre = "auto";
const intents = {};
let objectPoint = null;
let lastBoundary = null;
let boundaryFrames = 0;

function setAdvice(message) {
  if (advice.textContent !== message) advice.textContent = message;
}

function closeDetector() {
  clearTimeout(detectorTimeout);
  if (detector) detector.terminate();
  detector = null;
  detectorReady = false;
  detectionBusy = false;
  lastSentFrame = -Infinity;
  receivedAt = -Infinity;
  frameSentAt = -Infinity;
  requestedCrop = null;
  detectedSubjects = [];
}

function startDetector() {
  const useGrid = () => {
    closeDetector();
    detectionStatus.textContent = "検出を利用できません。グリッドを見ながら撮影できます。";
  };
  detectionStatus.textContent = "検出モデルを準備中です。準備中も撮影できます。";
  try {
    if (!detectionContext) throw new Error("Canvas unavailable");
    detector = new Worker("detector-worker.js", { type: "module" });
    const worker = detector;
    worker.addEventListener("message", ({ data }) => {
      if (worker !== detector) return;
      clearTimeout(detectorTimeout);
      if (data.type === "ready") {
        detectorReady = true;
        detectionStatus.textContent = "人物・料理・スマホの候補を端末内で検出します。";
        checkFrame();
      } else if (data.type === "result") {
        if (requestedCrop === currentCrop) {
          detectedSubjects = data.subjects;
          receivedAt = frameSentAt;
        }
        detectionBusy = false;
        checkFrame();
      } else if (data.type === "unavailable") {
        useGrid();
      }
    });
    worker.addEventListener("error", () => {
      if (worker === detector) useGrid();
    });
    detectorTimeout = setTimeout(useGrid, 45000);
    worker.postMessage({ type: "init" });
  } catch {
    useGrid();
  }
}

function resetGuidance() {
  lastCue = "";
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
    closeDetector();
  } else if (!detectionEnabled.checked) {
    closeDetector();
    detectionStatus.textContent = "自動検出はオフです。グリッドを見ながら撮影できます。";
  } else if (genre === "landscape") {
    closeDetector();
    detectionStatus.textContent = "長く水平に続く境目があるとき、点線で示します。";
  } else {
    if (!detector) startDetector();
  }
}

function queueDetection(now, crop) {
  if (!detectorReady || detectionBusy || now - lastSentFrame < 800) return;
  const scale = detectorSize / Math.max(crop[2], crop[3]);
  const width = Math.round(crop[2] * scale);
  const height = Math.round(crop[3] * scale);
  const x = Math.floor((detectorSize - width) / 2);
  const y = Math.floor((detectorSize - height) / 2);

  detectionContext.fillStyle = "#000";
  detectionContext.fillRect(0, 0, detectorSize, detectorSize);
  detectionContext.drawImage(video, ...crop, x, y, width, height);
  const { data } = detectionContext.getImageData(0, 0, detectorSize, detectorSize);
  detectionBusy = true;
  lastSentFrame = now;
  frameSentAt = now;
  requestedCrop = currentCrop;
  detectorTimeout = setTimeout(() => {
    closeDetector();
    detectionStatus.textContent = "検出に時間がかかっています。グリッドを見ながら撮影できます。";
  }, 5000);
  detector.postMessage({ type: "frame", buffer: data.buffer, content: { x, y, width, height } }, [data.buffer]);
}

function selectDetectedSubject(now, intent) {
  if (now - receivedAt > 2100) return null;
  const relevant = detectedSubjects.filter(({ kind }) => genre === "auto" || ({
    person: kind === "person",
    food: kind === "food" || kind === "dish",
    object: kind === "phone",
  })[genre]);
  const food = relevant.filter(({ kind }) => kind === "food");
  const matchingDishes = genre === "food" && intent === "plate" ? relevant.filter((dish) =>
    dish.kind === "dish" && food.some((candidate) => {
      const x = candidate.left + candidate.width / 2;
      const y = candidate.top + candidate.height / 2;
      return x >= dish.left && x <= dish.left + dish.width && y >= dish.top && y <= dish.top + dish.height;
    })) : [];
  const candidates = matchingDishes.length ? matchingDishes
    : food.length ? relevant.filter(({ kind }) => kind !== "dish") : relevant;
  const ranked = candidates
    .map((candidate) => ({
      candidate,
      rank: candidate.confidence + 0.28 * Math.sqrt(candidate.width * candidate.height)
        - 0.14 * Math.abs(candidate.left + candidate.width / 2 - 0.5),
    }))
    .sort((first, second) => second.rank - first.rank);
  const [first, second] = ranked;
  return first && (!second || first.rank - second.rank >= 0.09) ? first.candidate : null;
}

function stopCamera(message = messages.idle) {
  cameraSession += 1;
  clearInterval(lightTimer);
  closeDetector();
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
  capturing = false;
  resetGuidance();
  cameraStart.disabled = false;
  cameraStart.hidden = false;
  cameraStart.textContent = "カメラを開始";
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
  choosingIntent = false;
  cameraView.classList.add("controls-hidden");
  controlsToggle.setAttribute("aria-expanded", "false");
}

function showCameraControls() {
  clearTimeout(controlsTimer);
  cameraView.classList.remove("controls-hidden");
  controlsToggle.setAttribute("aria-expanded", "true");
  if (!cameraView.classList.contains("camera-live")) return;
  controlsTimer = setTimeout(() => {
    // Keep controls in place while a native picker or keyboard focus is using them.
    const focused = document.activeElement;
    const keyboardFocus = focused.matches(":focus-visible")
      && (subjectMode.contains(focused) || focused === detectionEnabled || focused === clearObjectMarker);
    if (choosingIntent || keyboardFocus) showCameraControls();
    else hideCameraControls();
  }, controlsVisibleFor);
}

function setLiveCamera(live) {
  const fullscreen = live && mobileCamera.matches;
  cameraView.classList.toggle("camera-live", fullscreen);
  for (const element of cameraBackground) element.inert = fullscreen;
  choosingIntent = false;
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
    ? "通常の写真は映像全体を保存します。横長で撮るには、端末を横に構えてください。"
    : "枠を見ながら、好きなタイミングで撮影できます。";
  setCameraRatio(mode === "original" ? 4 / 3 : selectedOutputRatio());
  video.setAttribute("aria-label", mode === "original" ? "映像全体を撮影する範囲" : `${selectedLayout().ratio}で撮影する範囲`);
}

function setCameraMission(mission) {
  cameraMission = mission;
  missionNote.textContent = mission?.instruction ?? "";
  missionNote.hidden = !mission;
  missionCancel.hidden = !mission?.firstSource;
  syncDetectionOption();
}

function showView(view, mission = null) {
  setCameraMission(mission);
  editorView.hidden = view !== "editor";
  cameraView.hidden = view !== "camera";
  practiceView.hidden = view !== "practice";
  receiptView.hidden = view !== "receipt";
  modes.hidden = view === "practice" || view === "receipt";
  editMode.setAttribute("aria-pressed", String(view === "editor"));
  cameraMode.setAttribute("aria-pressed", String(view === "camera"));
  practiceMode.setAttribute("aria-pressed", String(view === "practice"));
  receiptMode.setAttribute("aria-pressed", String(view === "receipt"));
  if (view === "camera") {
    if (!cameraStream) syncCameraFormat();
  } else {
    stopCamera();
  }
  syncEditorEntry();
  const title = view === "editor" && !activeSource() ? "#start-title" : `#${view}-title`;
  document.querySelector(title).focus();
}

function openPracticeCamera(genre, intent, mission = null) {
  const subject = subjectMode.querySelector(`[value="${genre}"]`);
  subject.checked = true;
  subject.dispatchEvent(new Event("change", { bubbles: true }));
  if (intent) {
    compositionIntent.value = intent;
    compositionIntent.dispatchEvent(new Event("change", { bubbles: true }));
  }
  showView("camera", mission);
}

function frameCrop() {
  if (mode === "original") return [0, 0, video.videoWidth, video.videoHeight];
  if (cameraView.classList.contains("camera-live")) {
    const frame = cameraFrame.getBoundingClientRect();
    const guide = cropGuide.getBoundingClientRect();
    const scale = Math.max(frame.width / video.videoWidth, frame.height / video.videoHeight);
    const width = Math.min(video.videoWidth, guide.width / scale);
    const height = Math.min(video.videoHeight, guide.height / scale);
    return [(video.videoWidth - width) / 2, (video.videoHeight - height) / 2, width, height];
  }
  return coverFrame(video.videoWidth, video.videoHeight, frameRatio);
}

function lightingState(pixels) {
  let total = 0;
  let centerTotal = 0;
  let centerCount = 0;
  let brightCount = 0;

  for (let y = 0; y < sampleHeight; y += 1) {
    for (let x = 0; x < sampleWidth; x += 1) {
      const index = (y * sampleWidth + x) * 4;
      const luma = 0.2126 * pixels[index] + 0.7152 * pixels[index + 1] + 0.0722 * pixels[index + 2];
      total += luma;
      if (luma >= 236) brightCount += 1;
      if (x >= 12 && x < 36 && y >= 16 && y < 48) {
        centerTotal += luma;
        centerCount += 1;
      }
    }
  }

  // Provisional display-space cues for the video preview, not exposure measurements.
  const count = sampleWidth * sampleHeight;
  const center = centerTotal / centerCount;
  const surroundings = (total - centerTotal) / (count - centerCount);
  if (total / count < 54) return "dark";
  if (center < 102 && surroundings - center > 62) return "backlit";
  if (brightCount / count > 0.38) return "bright";
  return "ready";
}

function syncDetectionOption() {
  const lightMission = cameraMission?.genre === "auto";
  detectionOption.hidden = lightMission || genre === "plush";
  detectionDownload.textContent = lightMission ? "光の向きは映像の明るさを使って案内します。"
    : genre === "plush" ? "ぬい撮りではガイド線と手動の目印を使います。" : objectModelNote;
}

function syncCompositionOptions() {
  const choices = compositionPresets[genre];
  compositionOptions.hidden = !choices;
  if (choices) {
    compositionIntent.replaceChildren(...Object.entries(choices).map(([value, preset]) =>
      new Option(preset.label, value, false, value === intents[genre])));
  }
  const plush = genre === "plush";
  const subjectName = subjectMode.querySelector("[name=subject]:checked").labels[0].textContent.trim();
  controlsToggle.textContent = subjectName;
  controlsToggle.setAttribute("aria-label", `${subjectName}：撮影モードと構図の設定`);
  syncDetectionOption();
  objectPicker.hidden = (genre !== "object" && !plush) || cameraStop.hidden;
  objectPicker.setAttribute("aria-label", plush ? "ぬいの目印を置く" : "モノ撮りの目印を置く");
  objectHelp.hidden = objectPicker.hidden;
  syncCompositionTarget();
}

function syncCompositionTarget() {
  const intent = compositionIntent.value;
  const preset = compositionPresets[genre]?.[intent];
  compositionTarget.hidden = !preset || cameraStop.hidden;
  compositionTarget.dataset.guide = genre === "person" && intent === "full" ? "full" : "";
  compositionTarget.classList.toggle("target-x", preset?.x !== undefined);
  compositionTarget.classList.toggle("target-y", preset?.y !== undefined);
  compositionTarget.style.setProperty("--target-x", `${(preset?.x ?? 0.5) * 100}%`);
  compositionTarget.style.setProperty("--target-y", `${(preset?.y ?? 0.5) * 100}%`);
}

function setObjectPoint(point) {
  const clamp = (value) => Math.max(0, Math.min(1, value));
  objectPoint = point ? { x: clamp(point.x), y: clamp(point.y) } : null;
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
  grid.hidden = false;
  if (capturing) return;
  if (!lightContext) {
    setAdvice(messages.ready);
    return;
  }

  try {
    const crop = frameCrop();
    const cropKey = crop.map(Math.round).join(",");
    if (currentCrop !== cropKey) {
      currentCrop = cropKey;
      detectedSubjects = [];
      receivedAt = -Infinity;
      setObjectPoint(null);
      resetGuidance();
    }
    lightContext.drawImage(video, ...crop, 0, 0, sampleWidth, sampleHeight);
    const pixels = lightContext.getImageData(0, 0, sampleWidth, sampleHeight).data;
    const lighting = lightingState(pixels);
    const now = performance.now();
    const lightMission = cameraMission?.genre === "auto";
    const canDetect = !lightMission && genre !== "plush" && detectionEnabled.checked && lighting !== "dark" && !objectPoint;
    const intent = compositionIntent.value;
    const preset = compositionPresets[genre]?.[intent];
    let subject = null;
    if (genre === "landscape") {
      showLandscapeBoundary(canDetect ? horizontalBoundary(pixels, sampleWidth, sampleHeight) : null);
    } else if (canDetect) {
      queueDetection(now, crop);
      subject = selectDetectedSubject(now, intent);
      if (!subject && genre === "auto" && (!detectorReady || detectedSubjects.length === 0)) {
        subject = findSubject(pixels, sampleWidth, sampleHeight);
      }
    }
    const framing = objectPoint && genre === "object" ? "marked" : genreFramingCue(subject, genre, intent, preset);
    const needsMovement = !["uncertain", "framed", "guide", "marked"].includes(framing);
    const cue = lightMission || (lighting !== "ready" && !needsMovement) ? lighting
      : !preset && !detectionEnabled.checked ? "ready" : framing;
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
      setAdvice(cue === "guide" ? preset.guide : messages[cue]);
    }
  } catch {
    resetGuidance();
    setAdvice(messages.ready);
  }
}

function showSubject(subject) {
  subjectFrame.hidden = !subject;
  if (!subject) return;
  subjectFrame.style.left = `${subject.left * 100}%`;
  subjectFrame.style.top = `${subject.top * 100}%`;
  subjectFrame.style.width = `${subject.width * 100}%`;
  subjectFrame.style.height = `${subject.height * 100}%`;
  subjectFrame.dataset.label = { person: "人物", food: "料理", dish: "食器", phone: "スマホ" }[subject.kind] ?? "";
}

async function startCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setAdvice("この環境ではカメラを使えません。Safariのプレビューを開くか、写真を整える画面で既存の写真を選んでください。");
    return;
  }

  const session = ++cameraSession;
  cameraStart.disabled = true;
  modes.disabled = true;
  cameraStart.textContent = "カメラに接続中";
  setAdvice("カメラへのアクセスを許可してください。");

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
        if (session === cameraSession) stopCamera("カメラとの接続が切れました。もう一度開始できます。");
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
    advice.after(subjectMode);
    syncCompositionOptions();
    updateDetection();
    setAdvice("映像を確認しています。");
    checkFrame();
    (shutter.disabled ? cameraStop : shutter).focus({ preventScroll: true });
    lightTimer = setInterval(checkFrame, 280);
  } catch (error) {
    if (session !== cameraSession) return;
    const message = error.name === "NotAllowedError"
      ? "カメラへのアクセスが許可されませんでした。設定を確認するか、既存の写真を選んでください。"
      : "カメラを開始できませんでした。もう一度試すか、既存の写真を選んでください。";
    stopCamera(message);
  }
}

function updateCaptureSize() {
  if (mode !== "original" || !cameraStream || !video.videoWidth || !video.videoHeight) return;
  setCameraRatio(video.videoWidth / video.videoHeight);
  const size = originalDimensions(video.videoWidth, video.videoHeight);
  captureSize.textContent = `${size.width} × ${size.height} px`;
  captureSize.hidden = false;
}

async function captureMissionPreview(capture) {
  const thumb = document.createElement("canvas");
  const scale = Math.min(1, 420 / Math.max(capture.width, capture.height));
  thumb.width = Math.max(1, Math.round(capture.width * scale));
  thumb.height = Math.max(1, Math.round(capture.height * scale));
  try {
    thumb.getContext("2d", { alpha: false }).drawImage(capture, 0, 0, thumb.width, thumb.height);
    return await encode(thumb, 0.86);
  } catch {
    return null;
  } finally {
    thumb.width = thumb.height = 0;
  }
}

async function takePhoto() {
  if (shutter.disabled || capturing) return;
  const session = cameraSession;
  const mission = cameraMission;
  capturing = true;
  shutter.disabled = true;
  setAdvice("撮った画像を準備しています。");

  const capture = document.createElement("canvas");
  const crop = frameCrop();
  const size = mode === "original" ? originalDimensions(crop[2], crop[3])
    : { width: Math.max(1, Math.round(crop[2])), height: Math.max(1, Math.round(crop[3])) };
  capture.width = size.width;
  capture.height = size.height;

  let blob = null;
  let missionTake = null;
  let firstMissionSource = null;
  try {
    const drawing = capture.getContext("2d", { alpha: false });
    drawing.drawImage(video, ...crop, 0, 0, capture.width, capture.height);
    blob = await new Promise((resolve) => capture.toBlob(resolve, "image/jpeg", mode === "original" ? 0.97 : 0.94));
    if (session === cameraSession && blob?.type === "image/jpeg" && mission) {
      const { firstSource, ...task } = mission;
      firstMissionSource = firstSource;
      missionTake = { mission: task, preview: await captureMissionPreview(capture) };
    }
  } catch {
    // A stopped stream may no longer provide the frame the user saw.
  } finally {
    capture.width = 0;
    capture.height = 0;
  }

  if (session !== cameraSession) return;
  if (!blob || blob.type !== "image/jpeg") {
    capturing = false;
    checkFrame();
    setAdvice("画像にできませんでした。映像が表示されてからもう一度押してください。");
    return;
  }

  showView("editor");
  await selectPhoto(blob, mode === "original" ? "撮影した写真です。寸法を確認してから保存できます。" : "撮影した写真です。枠を確認してから保存できます。", {
    cameraJPEG: mode === "original",
    missionTake,
    firstMissionSource,
  });
}

setAdvice(messages.idle);
editMode.addEventListener("click", () => showView("editor"));
cameraMode.addEventListener("click", () => showView("camera"));
document.querySelector("#start-camera").addEventListener("click", () => showView("camera"));
practiceMode.addEventListener("click", () => showView("practice"));
receiptMode.addEventListener("click", () => showView("receipt"));
missionRetake.addEventListener("click", () => {
  const source = activeSource();
  const take = source?.missionTake;
  if (!take || mode === "carousel") return;
  const firstSource = missionPairs.get(source)?.first ?? source;
  openPracticeCamera(take.mission.genre, take.mission.intent, { ...take.mission, firstSource });
});
missionCancel.addEventListener("click", () => {
  showView("editor");
  missionRetake.focus();
});
cameraStart.addEventListener("click", startCamera);
cameraStop.addEventListener("click", () => {
  stopCamera("カメラを停止しました。");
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
compositionIntent.addEventListener("pointerdown", () => { choosingIntent = true; });
for (const type of ["change", "blur"]) {
  compositionIntent.addEventListener(type, () => {
    if (!choosingIntent) return;
    choosingIntent = false;
    if (type === "change") compositionIntent.blur();
    showCameraControls();
  });
}
cameraView.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && cameraView.classList.contains("camera-live")) cameraStop.click();
});
detectionEnabled.addEventListener("change", () => {
  if (!cameraStop.hidden) {
    resetGuidance();
    updateDetection();
    checkFrame();
  }
});
shutter.addEventListener("click", takePhoto);
subjectMode.addEventListener("change", ({ target }) => {
  if (target === compositionIntent) {
    intents[genre] = target.value;
    syncCompositionTarget();
  } else {
    genre = target.value;
    setObjectPoint(null);
    syncCompositionOptions();
  }
  if (cameraMission && (cameraMission.genre !== genre || (cameraMission.intent && cameraMission.intent !== compositionIntent.value))) {
    setCameraMission(null);
  }
  if (cameraStop.hidden) return;
  if (target !== compositionIntent) updateDetection();
  resetGuidance();
  setAdvice(compositionPresets[genre]?.[compositionIntent.value]?.guide ?? messages.checking);
  checkFrame();
});
objectPicker.addEventListener("click", (event) => {
  const bounds = objectPicker.getBoundingClientRect();
  setObjectPoint(event.detail === 0 ? { x: 0.5, y: 0.5 } : {
    x: (event.clientX - bounds.left) / bounds.width,
    y: (event.clientY - bounds.top) / bounds.height,
  });
  resetGuidance();
  if (genre === "object") setAdvice(messages.marked);
});
objectPicker.addEventListener("keydown", (event) => {
  const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (event.key === "Delete") {
    setObjectPoint(null);
    return;
  }
  const move = moves[event.key];
  if (!move || !objectPoint) return;
  event.preventDefault();
  setObjectPoint({ x: objectPoint.x + move[0] * 0.04, y: objectPoint.y + move[1] * 0.04 });
});
clearObjectMarker.addEventListener("click", () => {
  setObjectPoint(null);
  objectPicker.focus({ preventScroll: true });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && !cameraView.hidden) stopCamera("カメラを停止しました。続けるには再開してください。");
});
window.addEventListener("pagehide", () => stopCamera());

if (window.location.hash === "#camera") showView("camera");
