"use strict";

// What the person wants to photograph: the subject and composition, the practice task, and a subject marked by hand.
const subjectFrame = document.querySelector("#subject-frame");
const missionNote = document.querySelector("#camera-mission");
const compositionOptions = document.querySelector("#composition-options");
const compositionIntents = document.querySelector("#composition-intents");
const compositionTarget = document.querySelector("#composition-target");
const objectMarker = document.querySelector("#object-marker");
const objectHelp = document.querySelector("#object-pick-help");
const detectionOption = document.querySelector("#detection-option");
const detectionDownload = document.querySelector("#detection-download");
const objectModelNote = detectionDownload.textContent;
const subjectLabels = {
  person: t("人物"), food: t("料理"), dish: t("食器"), phone: t("スマホ"), animal: t("動物"), drink: t("飲み物"),
  plush: t("ぬい"), plant: t("植物"), vehicle: t("乗り物"), goods: t("小物"),
  main: t("主役"),
};
const intents = {};
let genre = "auto";
let cameraMission = null;
let objectPoint = null;

function selectedIntent() {
  return compositionIntents.querySelector(":checked")?.value;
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

function syncDetectionOption() {
  const lightMission = cameraMission?.genre === "auto";
  detectionOption.hidden = lightMission;
  detectionDownload.textContent = lightMission ? t("光の向きは映像の明るさを使って案内します。")
    : !cameraOptions.detection ? t("自動検出はオフです。詳細設定でオンにできます。")
      : genre === "plush" ? t("ぬいを探して枠で示します。違うものに枠が付いたら、ぬいをタップしてください。初回に配信元から最大約30 MBを取得し、映像は端末内で処理します。")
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

const savedSubject = savedChoices.get("subject");
checkSavedOption(subjectMode, "subject", savedSubject.genre);
genre = subjectMode.querySelector("[name=subject]:checked").value;
Object.assign(intents, savedSubject.intents);
syncCompositionOptions();
