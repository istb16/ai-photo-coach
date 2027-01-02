"use strict";

// The controls for old photos: scratches, faded light and color. The marks of the scratches can be corrected by hand.
const repairTools = (() => {
  const panel = document.querySelector("#tool-repair");
  const choices = document.querySelector("#repair-choices");
  const strength = document.querySelector("#repair-strength");
  const amount = document.querySelector("#repair-amount");
  const value = document.querySelector("#repair-value");
  const status = document.querySelector("#repair-status");
  const editMarks = document.querySelector("#edit-marks");
  const markModes = document.querySelector("#mark-modes");
  const resetMarks = document.querySelector("#reset-marks");
  const help = t(status.textContent);
  const brush = 0.025;
  let source = null;
  let chosen = photoRepair.none.repair;
  let isEditing = false;
  const hasChangedMarks = new WeakSet();

  function message() {
    const isInUse = chosen.scratches || chosen.fade || chosen.colors;
    if (!source || !isInUse) return help;
    const step = photoRepair.step(source);
    if (step === "scratches") return t("傷を探して直しています。数秒から数十秒かかります。");
    if (step === "colors") return t("色を付けています。");
    const failure = photoRepair.failure(source);
    if (failure === "full") return t("傷の印が多すぎて直せませんでした。「傷の印を直す」で印を減らしてください。");
    if (failure) return t("処理できませんでした。通信を確かめて、もう一度選んでください。");
    if (isEditing) return t("赤い所を傷として直します。写真をなぞると印を足したり消したりできます。");
    if (chosen.scratches && !photoRepair.hasScratches(source)) return t("傷は見つかりませんでした。「傷の印を直す」で、直したい所をなぞれます。");
    if (chosen.colors && photoRepair.hasColor(source)) return t("この写真には色があるので、カラー化はせずに今の色を残しました。");
    if (chosen.colors) return t("AIが推定した色です。実際の色とは違うことがあります。");
    return chosen.scratches ? t("傷を直しました。消えすぎた所や残った傷は「傷の印を直す」で直せます。") : t("色あせを直しました。");
  }

  function showMarks() {
    const marks = source && isEditing && !panel.hidden ? photoRepair.marks(source) : null;
    if (!marks) {
      markPainter.hide("repair");
      return;
    }
    markPainter.show({
      owner: "repair", marks, label: t("傷の印を直す"),
      settings: () => ({ width: brush, isErasing: markModes.querySelector(":checked").value === "remove" }),
      isLocked: () => photoRepair.isWorking(source),
      onPaint: () => {
        hasChangedMarks.add(source);
        photoRepair.changeMarks(source, marks);
        photoAdjustments.redraw(source);
      },
    });
  }

  function refresh(item, repair) {
    if (item !== source) isEditing = false;
    source = item;
    chosen = item ? repair : photoRepair.none.repair;
    choices.disabled = amount.disabled = !item;
    for (const input of choices.querySelectorAll("input")) {
      input.checked = chosen[input.value];
      showStrength(input, !input.checked ? 0 : input.value === "colors" ? chosen.amount : 100);
    }
    strength.hidden = !chosen.colors || photoRepair.hasColor(item);
    amount.value = String(chosen.amount);
    value.value = `${chosen.amount}%`;
    const canEdit = chosen.scratches && Boolean(item && photoRepair.marks(item));
    if (!canEdit) isEditing = false;
    editMarks.hidden = !canEdit;
    editMarks.setAttribute("aria-expanded", String(isEditing));
    showText(editMarks.querySelector("span"), isEditing ? t("印を閉じる") : t("傷の印を直す"));
    markModes.hidden = !isEditing;
    resetMarks.hidden = !isEditing || !hasChangedMarks.has(item);
    showText(status, message());
    showMarks();
  }

  // A click also counts on a choice that is already set, to try again after a failure.
  choices.addEventListener("click", ({ target }) => {
    if (!source || target.type !== "checkbox") return;
    const isRetry = !target.checked && photoRepair.failure(source) && target.value !== "fade";
    const repair = { ...chosen, [target.value]: target.checked || Boolean(isRetry) };
    photoRepair.choose(source, repair);
    photoAdjustments.suggest({ repair });
  });
  amount.addEventListener("input", () => {
    if (source) photoAdjustments.suggest({ repair: { ...chosen, amount: amount.valueAsNumber } }, true);
  });
  editMarks.addEventListener("click", () => {
    isEditing = !isEditing;
    photoAdjustments.show();
  });
  resetMarks.addEventListener("click", () => {
    editMarks.focus();
    hasChangedMarks.delete(source);
    photoRepair.changeMarks(source, null);
    photoAdjustments.redraw(source);
  });

  return { refresh };
})();
