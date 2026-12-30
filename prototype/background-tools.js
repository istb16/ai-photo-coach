"use strict";

// The control that blurs the background. The subject is looked for when it is first used, not before.
const backgroundTools = (() => {
  const amount = document.querySelector("#background-amount");
  const value = document.querySelector("#background-value");
  const status = document.querySelector("#background-status");
  const reset = document.querySelector("#reset-background");
  const help = t(status.textContent);
  const finder = createPhotoFinder(backgroundOutline.find);
  let source = null;

  function message(background) {
    if (!source || !background) return help;
    if (finder.isLooking(source)) return t("主役を探しています。");
    if (finder.hasFailed(source)) return t("主役を調べられませんでした。通信を確かめて、もう一度操作してください。");
    return finder.result(source) ? t("主役を残して背景をぼかしました。")
      : t("残す主役が見つからないため、ぼかしていません。主役がはっきり写った写真で使えます。");
  }

  function refresh(item, background) {
    source = item;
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
    photoAdjustments.suggest({ background: amount.valueAsNumber });
  });
  reset.addEventListener("click", () => {
    amount.focus();
    photoAdjustments.suggest({ background: 0 });
  });

  finder.onChange(photoAdjustments.redraw);

  return { refresh, isLooking: finder.isLooking, outline: (item) => finder.result(item) ?? null };
})();
