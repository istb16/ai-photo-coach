"use strict";

// The controls that finish light and color in one go, and how strongly.
const lookTools = (() => {
  const looks = document.querySelector("#looks");
  const status = document.querySelector("#look-status");
  const strength = document.querySelector("#look-strength");
  const amount = document.querySelector("#look-amount");
  const value = document.querySelector("#look-value");
  const help = t(status.textContent);
  const finished = {
    person: t("人物に合わせて整えました。"), animal: t("動物に合わせて整えました。"), plant: t("植物に合わせて整えました。"),
    food: t("料理に合わせて整えました。"), dish: t("料理に合わせて整えました。"), drink: t("飲み物に合わせて整えました。"),
  };
  let source = null;
  let chosen = "none";

  function message() {
    const state = photoCheck.state(source);
    if (state === "none") return help;
    if (chosen === "none") return "";
    if (state === "waiting") return t("写っているものを調べています。");
    return finished[photoCheck.content(source)?.kind] ?? t("写真に合わせて整えました。");
  }

  function refresh(item, choices) {
    source = item;
    looks.disabled = amount.disabled = !item;
    if (!item) return;
    chosen = choices.look;
    looks.querySelector(`[value="${chosen}"]`).checked = true;
    for (const input of looks.querySelectorAll("input")) {
      showStrength(input, input.checked && chosen !== "none" ? choices.amount : 0);
    }
    strength.hidden = chosen === "none";
    amount.value = String(choices.amount);
    value.value = `${choices.amount}%`;
    const text = message();
    showText(status, text);
    status.hidden = !text;
  }

  looks.addEventListener("change", ({ target }) => {
    if (!source) return;
    // The first look at a photo finds out what is in it. The light and color of the whole photo do until then.
    if (chosen === "none") {
      photoCheck.check(source, { genre: "auto", findsSubjects: cameraOptions.detection, guided: false });
    }
    photoAdjustments.suggest({ look: target.value });
  });
  amount.addEventListener("input", () => {
    if (source) photoAdjustments.suggest({ amount: amount.valueAsNumber }, true);
  });

  return { refresh };
})();
