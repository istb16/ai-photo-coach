"use strict";

// Starting, stopping, switching and leaving the camera, which bring the other camera files together.
const placeholder = document.querySelector("#camera-placeholder");
const cameraSetup = document.querySelector("#camera-setup");
let detecting = cameraOptions.detection;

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

function openCameraScreen() {
  placeholder.hidden = true;
  cameraStart.hidden = true;
  cameraStop.hidden = false;
  setLiveCamera(true);
  cameraAdvice.after(subjectMode);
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

    openCameraScreen();
    guideCamera();
    (shutter.disabled ? cameraStop : shutter).focus({ preventScroll: true });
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

// Another app may need the camera, and the picture is of no use meanwhile. Only the screen stays.
function leaveCamera() {
  rememberOpenCamera({ facing, ratio: frameRatio });
  nightPhoto.close();
  subjectDetector.close();
  setCapturing(false);
  disconnectCamera(t("カメラを再開しています。"));
  // The light and the color lock belong to the stopped camera. Zoom, timer and brightness stay as chosen.
  cameraTools.sync(null);
  cameraLevel.sync(false);
}

// After a reload, show the camera screen as it was right away. The camera itself takes a moment to connect.
function restoreCameraScreen({ facing: remembered, ratio }) {
  closeSplash();
  facing = remembered;
  showView("camera");
  setCameraRatio(ratio);
  photoCheck.pause();
  modes.disabled = true;
  openCameraScreen();
  shutter.hidden = false;
  setAdvice(t("カメラを再開しています。"));
  cameraStop.focus({ preventScroll: true, focusVisible: false });
}

async function returnToCamera() {
  const remembered = takeOpenCamera();
  if (cameraStop.hidden) {
    if (!remembered) return;
    restoreCameraScreen(remembered);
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

cameraStart.addEventListener("click", startCamera);
cameraStop.addEventListener("click", () => {
  stopCamera(t("カメラを停止しました。"));
  cameraStart.focus();
});
mobileCamera.addEventListener("change", () => {
  if (cameraStop.hidden) return;
  setLiveCamera(true);
  updateCaptureSize();
});
cameraView.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && cameraView.classList.contains("camera-live")) cameraStop.click();
});
settingsButton.addEventListener("click", () => {
  cameraTools.cancelCountdown();
  cameraSettings.open();
});
cameraSettings.onChange(applyCameraOptions);
switchButton.addEventListener("click", switchCamera);
document.addEventListener("visibilitychange", () => {
  if (document.hidden && heldStream) releaseHeldCamera(t("カメラが止まり、色味の固定が外れました。"));
  if (!document.hidden) returnToCamera();
  else if (!cameraStop.hidden) leaveCamera();
  else if (!cameraView.hidden) stopCamera(t("カメラを停止しました。続けるには再開してください。"));
});
window.addEventListener("pagehide", () => stopCamera());

applyCameraOptions();

if (window.location.hash === "#camera") showView("camera");
if (!document.hidden) returnToCamera();
