"use strict";

// The controls that take things out of a photo: paint over them, erase them, and go back step by step.
const eraserTools = (() => {
  const panel = document.querySelector("#tool-eraser");
  const width = document.querySelector("#eraser-width");
  const status = document.querySelector("#eraser-status");
  const shadow = document.querySelector("#erase-shadow");
  const erase = document.querySelector("#erase-marked");
  const clear = document.querySelector("#clear-eraser");
  const undo = document.querySelector("#undo-eraser");
  const help = t(status.textContent);
  const painted = new WeakMap();
  let source = null;
  let erased = [];

  function message() {
    if (!source) return help;
    if (photoRepair.step(source) === "erase") return t("消しています。数秒から数十秒かかります。");
    const failure = photoRepair.failure(source);
    if (failure === "full") return t("塗った所が広すぎて消せませんでした。塗る所を減らしてください。");
    if (failure && painted.has(source)) return t("消せませんでした。通信を確かめて、もう一度「消す」を押してください。");
    if (painted.has(source)) return shadow.checked
      ? t("塗り終えたら「消す」を押してください。近くの影や映り込みも探して消します。")
      : t("影もいっしょに塗ると、跡が残りにくくなります。塗り終えたら「消す」を押してください。");
    if (!erased.length) return help;
    return erased.at(-1).hasShadow
      ? t("塗った所と、影や映り込みを消しました。続けて別の所も消せます。")
      : t("塗った所を消しました。続けて別の所も消せます。");
  }

  function showMarks() {
    if (!source || panel.hidden) {
      markPainter.hide("eraser");
      return;
    }
    const item = source;
    const marks = painted.get(item) ?? blank.get(item);
    markPainter.show({
      owner: "eraser", marks, label: t("消したい所を塗る"),
      settings: () => ({ width: width.valueAsNumber / 100, isErasing: false }),
      isLocked: () => photoRepair.step(item) === "erase",
      onPaint: () => {
        painted.set(item, marks);
        photoAdjustments.show();
      },
    });
  }

  // Canvases without a mark yet, in the shape of each photo.
  const blank = new WeakMap();

  function refresh(item, patches) {
    source = item;
    erased = item ? patches : [];
    if (item && !panel.hidden && !blank.has(item)) blank.set(item, photoRepair.createMarks(photo.image));
    const isBusy = Boolean(item) && photoRepair.step(item) === "erase";
    width.disabled = !item;
    erase.disabled = clear.disabled = isBusy || !painted.has(item);
    undo.disabled = isBusy || !erased.length;
    showText(status, message());
    showMarks();
  }

  function forget(item) {
    painted.delete(item);
    blank.delete(item);
  }

  erase.addEventListener("click", () => {
    const item = source;
    photoRepair.erase(item, painted.get(item), shadow.checked, photoAdjustments.get(item), (patch) => {
      forget(item);
      photoAdjustments.change(item, ({ erased: before }) => ({ erased: [...before, patch] }));
    });
    photoAdjustments.redraw(item);
  });
  clear.addEventListener("click", () => {
    width.focus();
    forget(source);
    photoAdjustments.show();
  });
  shadow.addEventListener("change", () => showText(status, message()));
  undo.addEventListener("click", () => {
    width.focus();
    photoAdjustments.suggest({ erased: erased.slice(0, -1) });
  });
  photoRepair.onChange((item) => photoAdjustments.redraw(item));

  return { refresh };
})();
