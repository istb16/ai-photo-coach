"use strict";

// The control that blurs the background. The subject is looked for when it is first used, not before.
const backgroundTools = (() => {
  const panel = document.querySelector("#tool-background");
  const amount = document.querySelector("#background-amount");
  const value = document.querySelector("#background-value");
  const status = document.querySelector("#background-status");
  const reset = document.querySelector("#reset-background");
  const help = t(status.textContent);
  const finder = createPhotoFinder(backgroundOutline.find);
  let source = null;

  function message(background) {
    if (!source) return help;
    if (finder.isLooking(source)) return t("主役を探しています。");
    if (finder.hasFailed(source)) return t("主役を調べられませんでした。通信を確かめて、もう一度操作してください。");
    if (finder.result(source) === undefined) return help;
    if (finder.result(source) && !background) return t("主役を見つけました。つまみで背景をぼかせます。");
    return finder.result(source) ? t("主役を残して背景をぼかしました。")
      : t("残す主役が見つからないため、ぼかしていません。主役がはっきり写った写真で使えます。");
  }

  function refresh(item, background) {
    source = item;
    // As with faces, automatic detection lets this start when the tool opens.
    if (source && !panel.hidden && cameraOptions.detection && !finder.hasFailed(source)) finder.look(source);
    const shown = item ? background : 0;
    amount.disabled = !item;
    amount.value = String(shown);
    value.value = `${shown}%`;
    reset.disabled = !shown;
    showText(status, message(shown));
  }

  amount.addEventListener("input", () => {
    if (!source) return;
    if (amount.valueAsNumber) finder.look(source);
    photoAdjustments.suggest({ background: amount.valueAsNumber }, true);
  });
  reset.addEventListener("click", () => {
    amount.focus();
    photoAdjustments.suggest({ background: 0 });
  });

  finder.onChange((item) => photoAdjustments.update(item, "background"));

  return { refresh, isLooking: finder.isLooking, outline: (item) => finder.result(item) ?? null };
})();
