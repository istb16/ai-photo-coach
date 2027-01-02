"use strict";

// The controls that take out noise or bring out detail.
const detailTools = (() => {
  const kinds = document.querySelector("#detail-kinds");
  const strength = document.querySelector("#detail-strength");
  const amount = document.querySelector("#detail-amount");
  const value = document.querySelector("#detail-value");
  const status = document.querySelector("#detail-status");
  const help = t(status.textContent);
  // From this many pixels on, bringing out detail takes about a minute on a phone.
  const largePhoto = 6e6;
  let source = null;
  let chosen = null;

  function message() {
    if (!source || chosen.kind === "none") return help;
    if (photoDetail.isWorking(source)) {
      // Screen readers read every change, so count in tens.
      const percent = Math.floor(photoDetail.share(source) * 10) * 10;
      const isLarge = chosen.kind === "finer" && mode === "original" && canvas.width * canvas.height > largePhoto;
      return isLarge ? t("処理しています。{percent}%（大きな写真なので、1分ほどかかります）", { percent }) : t("処理しています。{percent}%", { percent });
    }
    const failure = photoDetail.failure(source);
    if (failure === "unsupported") return t("この端末のブラウザでは使えません。iPhoneでは、iOSを最新にすると使えることがあります。");
    if (failure) return t("処理できませんでした。通信を確かめて、もう一度選んでください。");
    return chosen.kind === "clean" ? t("ノイズを減らしました。「重ねる」を押すと、続けて高画質化も使えます。") : t("細かい所をはっきりさせました。文字や模様の形が少し変わることがあります。");
  }

  function refresh(item, detail) {
    source = item;
    chosen = detail;
    const kind = item ? detail.kind : "none";
    kinds.disabled = amount.disabled = !item;
    kinds.querySelector(`[value="${kind}"]`).checked = true;
    for (const input of kinds.querySelectorAll("input")) {
      showStrength(input, input.checked && kind !== "none" ? detail.amount : 0);
    }
    strength.hidden = kind === "none";
    amount.value = String(detail.amount);
    value.value = `${detail.amount}%`;
    showText(status, message());
  }

  // A click also counts on the choice that is already set, to try again after a failure.
  kinds.addEventListener("click", ({ target }) => {
    if (!source || target.type !== "radio") return;
    if (target.value === chosen.kind && !photoDetail.failure(source)) return;
    photoDetail.choose(source, target.value);
    photoAdjustments.suggest({ detail: { ...chosen, kind: target.value } });
  });
  amount.addEventListener("input", () => {
    if (source) photoAdjustments.suggest({ detail: { ...chosen, amount: amount.valueAsNumber } }, true);
  });
  photoDetail.onChange((item, inProgress) => {
    if (inProgress) {
      if (item === source) showText(status, message());
    } else photoAdjustments.redraw(item);
  });

  return { refresh };
})();
