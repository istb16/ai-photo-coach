"use strict";

// Live guidance: measure the picture, follow the subject, and choose the one thing to say.
const grid = document.querySelector("#camera-grid");
const landscapeLine = document.querySelector("#landscape-line");
const subjectDetector = createSubjectDetector({
  video,
  onStatus: showDetectionStatus,
  onUpdate: checkFrame,
});
const advisor = createAdvisor();
const shakeMeter = createShakeMeter();
const lightSample = document.createElement("canvas");
lightSample.width = sampleWidth;
lightSample.height = sampleHeight;
const lightContext = lightSample.getContext("2d", { willReadFrequently: true });
let lightTimer;
let shownCue = "";
let shownGuide = "";
let shownHelp = "";
let problemUntil = 0;
let lastSubject = null;
let subjectChecks = 0;
let currentCrop;
let lastBoundary = null;
let boundaryFrames = 0;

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

function frameCrop() {
  if (mode === "original") return [0, 0, video.videoWidth, video.videoHeight];
  return coverFrame(video.videoWidth, video.videoHeight, frameRatio);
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
  if (!pictureReady || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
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
