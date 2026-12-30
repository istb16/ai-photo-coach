"use strict";

// The control that blurs the background. The subject is looked for when it is first used, not before.
const backgroundTools = (() => {
  const amount = document.querySelector("#background-amount");
  const value = document.querySelector("#background-value");
  const status = document.querySelector("#background-status");
  const reset = document.querySelector("#reset-background");
  const help = t(status.textContent);
  const outlines = new WeakMap();
  const failed = new WeakSet();
  const waiting = [];
  let source = null;

  async function find(item) {
    const resource = openImage(item);
    let detector = null;
    try {
      await resource.image.decode();
      detector = createPhotoDetector();
      return await backgroundBlur.find(resource.image, detector);
    } finally {
      detector?.close();
      releaseImage(resource);
    }
  }

  async function run() {
    const [item] = waiting;
    try {
      outlines.set(item, await find(item));
    } catch {
      // The next change of the control tries again.
      failed.add(item);
    }
    waiting.shift();
    photoAdjustments.redraw(item);
    if (waiting.length) run();
  }

  function look(item) {
    if (outlines.has(item) || waiting.includes(item)) return;
    failed.delete(item);
    waiting.push(item);
    if (waiting.length === 1) run();
  }

  function message(background) {
    if (!source || !background) return help;
    if (waiting.includes(source)) return t("主役を探しています。");
    if (failed.has(source)) return t("主役を調べられませんでした。通信を確かめて、もう一度操作してください。");
    return outlines.get(source) ? t("主役を残して背景をぼかしました。")
      : t("残す主役が見つからないため、ぼかしていません。主役がはっきり写った写真で使えます。");
  }

  function refresh(item, background) {
    source = item;
    const shown = item ? background : 0;
    amount.disabled = !item;
    amount.value = String(shown);
    value.value = `${shown}%`;
    reset.disabled = !shown;
    const text = message(shown);
    if (status.textContent !== text) status.textContent = text;
  }

  amount.addEventListener("input", () => {
    if (!source) return;
    if (amount.valueAsNumber) look(source);
    photoAdjustments.suggest({ background: amount.valueAsNumber });
  });
  reset.addEventListener("click", () => {
    amount.focus();
    photoAdjustments.suggest({ background: 0 });
  });

  return { refresh, outline: (item) => outlines.get(item) ?? null };
})();
