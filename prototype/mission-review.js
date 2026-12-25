"use strict";

// After a mission capture, show its review and compare the first take with the latest retake.
const missionReview = (() => {
  const review = document.querySelector("#mission-review");
  const retake = document.querySelector("#mission-retake");
  const comparison = document.querySelector("#mission-comparison");
  const firstImage = document.querySelector("#mission-first");
  const latestImage = document.querySelector("#mission-latest");
  const choice = document.querySelector("#mission-choice");
  const firstChoice = choice.querySelector('[value="first"]');
  const latestChoice = choice.querySelector('[value="latest"]');
  const pairs = new WeakMap();
  let displayedPair = null;

  function pair(first, latest) {
    const takes = { first, latest };
    pairs.set(first, takes);
    pairs.set(latest, takes);
  }

  function showThumbnail(image, thumbnail) {
    const previous = image.getAttribute("src");
    if (previous) URL.revokeObjectURL(previous);
    if (thumbnail) image.src = URL.createObjectURL(thumbnail);
    else image.removeAttribute("src");
  }

  function show(source) {
    const take = source?.missionTake;
    const takes = pairs.get(source);
    review.textContent = take?.mission.review ?? "";
    review.hidden = !take;
    retake.hidden = mode === "carousel" || !take;
    choice.hidden = mode === "carousel" || !takes;
    firstChoice.checked = Boolean(takes && source === takes.first);
    latestChoice.checked = Boolean(takes && source === takes.latest);

    const first = takes?.first.missionTake.preview;
    const latest = takes?.latest.missionTake.preview;
    const visiblePair = first && latest ? takes : null;
    if (visiblePair === displayedPair) return;
    displayedPair = visiblePair;
    comparison.hidden = !visiblePair;
    showThumbnail(firstImage, visiblePair && first);
    showThumbnail(latestImage, visiblePair && latest);
  }

  choice.addEventListener("change", ({ target }) => {
    const takes = pairs.get(activeSource());
    if (!takes || mode === "carousel") return;
    editSource(target === firstChoice ? takes.first : takes.latest);
  });
  retake.addEventListener("click", () => {
    const source = activeSource();
    const take = source?.missionTake;
    if (!take || mode === "carousel") return;
    const firstSource = pairs.get(source)?.first ?? source;
    openPracticeCamera(take.mission.genre, take.mission.intent, { ...take.mission, firstSource });
  });

  return { pair, show, focusRetake: () => retake.focus() };
})();
