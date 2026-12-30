"use strict";

// The controls that correct faces: one part at a time, each with its own strength or switch.
const faceTools = (() => {
  const panel = document.querySelector("#tool-face");
  const parts = document.querySelector("#face-parts");
  const strength = document.querySelector("#face-strength");
  const amount = document.querySelector("#face-amount");
  const switches = document.querySelector("#face-switch");
  const toggle = document.querySelector("#face-on");
  const status = document.querySelector("#face-status");
  const reset = document.querySelector("#reset-face");
  const names = { smooth: t("美肌"), wrinkles: t("シワを薄く"), eyes: t("目を大きく"), slim: t("顔を小さく") };
  const switchNames = { spots: t("シミ・ニキビを消す"), redEye: t("赤目を直す") };
  const help = t(status.textContent);
  const failed = new WeakSet();
  let source = null;
  let settings = faceRetouch.none;

  function chosenPart() {
    return parts.querySelector(":checked").value;
  }

  function message() {
    if (!source) return help;
    const faces = faceFinder.faces(source);
    if (faceFinder.isLooking(source)) return t("顔を探しています。");
    if (failed.has(source)) return t("顔を調べられませんでした。通信を確かめて、もう一度操作してください。");
    if (!faces) return help;
    if (!faces.length) return t("補正できる顔が見つかりませんでした。正面に近い、大きめの顔で使えます。");
    if (!faceRetouch.changes(settings)) return t("顔を見つけました。つまみやスイッチで整えられます。");
    return faces.length === 1 ? t("顔を整えました。") : t("{count}人の顔を整えました。", { count: faces.length });
  }

  function refreshControls() {
    const part = chosenPart();
    const isSwitch = part in switchNames;
    strength.hidden = isSwitch;
    switches.hidden = !isSwitch;
    if (isSwitch) {
      document.querySelector("#face-on-name").textContent = switchNames[part];
      toggle.checked = settings[part];
    } else {
      document.querySelector("#face-amount-name").textContent = names[part];
      amount.value = String(settings[part]);
      document.querySelector("#face-value").value = `${settings[part]}%`;
    }
    // Each button also shows what is set, since only one part is open at a time.
    for (const input of parts.querySelectorAll("input")) {
      const value = settings[input.value];
      input.parentElement.querySelector("output").value = value === true ? t("オン") : value ? String(value) : "";
    }
    markRowEnds(parts.querySelector(".button-row"));
  }

  // With automatic detection on, finding the faces starts when the tool opens, before the first correction needs them.
  function prepare() {
    if (source && !panel.hidden && cameraOptions.detection && !failed.has(source)) faceFinder.look(source);
  }

  function refresh(item, face) {
    source = item;
    prepare();
    settings = item ? face : faceRetouch.none;
    parts.disabled = amount.disabled = toggle.disabled = !source;
    reset.disabled = !faceRetouch.changes(settings);
    refreshControls();
    const text = message();
    if (status.textContent !== text) status.textContent = text;
  }

  function change(value, isMoving = false) {
    if (!source) return;
    const face = { ...settings, [chosenPart()]: value };
    if (faceRetouch.changes(face)) {
      failed.delete(source);
      faceFinder.look(source);
    }
    photoAdjustments.suggest({ face }, isMoving);
  }

  parts.addEventListener("change", ({ target }) => {
    showInRow(target.parentElement);
    refreshControls();
  });
  amount.addEventListener("input", () => change(amount.valueAsNumber, true));
  toggle.addEventListener("change", () => change(toggle.checked));
  reset.addEventListener("click", () => {
    parts.querySelector(":checked").focus();
    photoAdjustments.suggest({ face: faceRetouch.none });
  });
  faceFinder.onChange((item, faces) => {
    if (!faces) failed.add(item);
    photoAdjustments.update(item, "face");
  });

  return { refresh };
})();
