"use strict";

// Right after a capture, show the photo large with one note, and keep earlier takes to choose from.
const shotReview = (() => {
  const dialog = document.querySelector("#shot-review");
  const title = document.querySelector("#shot-title");
  const picture = document.querySelector("#shot-picture");
  const drawing = picture.getContext("2d");
  const note = document.querySelector("#shot-note");
  const fix = document.querySelector("#shot-fix");
  const help = document.querySelector("#shot-help");
  const progress = document.querySelector("#shot-progress");
  const more = document.querySelector("#shot-more");
  const moreAdvice = document.querySelector("#shot-advice");
  const message = document.querySelector("#shot-status");
  const choice = document.querySelector("#shot-choice");
  const list = document.querySelector("#shot-list");
  const saveShot = document.querySelector("#shot-save");
  const shareShot = document.querySelector("#shot-share");
  const back = document.querySelector("#shot-back");
  const thumbnails = [];
  let shown = null;
  let listed = null;
  let suggested = null;

  // Photos taken in a row share one list, so a retake never replaces an earlier photo.
  function add(source) {
    const shots = singleSource?.take?.shots ?? [];
    source.take.shots = shots;
    shots.push(source);
    photoCheck.check(source, source.take.context);
  }

  function shotOption(source, index) {
    const label = document.createElement("label");
    const option = document.createElement("input");
    option.type = "radio";
    option.name = "shot";
    option.value = String(index);
    label.append(option);
    if (source.take.preview) {
      const image = document.createElement("img");
      image.src = URL.createObjectURL(source.take.preview);
      image.alt = "";
      thumbnails.push(image.src);
      label.append(image);
    }
    const name = document.createElement("span");
    name.textContent = t("{number}枚目", { number: index + 1 });
    label.append(name);
    return label;
  }

  function listShots(shots) {
    if (listed === shots && list.children.length === shots.length) return;
    for (const url of thumbnails.splice(0)) URL.revokeObjectURL(url);
    list.replaceChildren(...shots.map(shotOption));
    listed = shots;
  }

  function show(source) {
    const take = mode === "carousel" ? null : source?.take;
    shown = take ? source : null;
    back.hidden = !take;
    // While switching between takes, the previous photo stays until the next one is drawn.
    if (!dialog.open) picture.hidden = true;
    if (!take) return;
    more.open = false;
    refreshAdvice();
    choice.hidden = take.shots.length < 2;
    listShots(take.shots);
    list.querySelectorAll("input")[take.shots.indexOf(source)].checked = true;
  }

  // The tip from the moment of capture stays until the closer look is ready, or when that finds nothing.
  function refreshAdvice() {
    if (!shown) return;
    const { take } = shown;
    const result = photoAdvice.review(shown);
    const findings = result?.findings ?? [];
    // A mission keeps its own question first, and the findings follow it.
    const first = take.mission ? null : findings[0];
    const settled = !take.mission && take.cue in suggestions && result?.judged[take.cue] === 0;
    note.textContent = first?.text ?? (settled ? t("気になる点は見つかりませんでした。残したいものが枠に入っているか確認しましょう。") : take.note);
    suggested = first?.fix ?? null;
    fix.hidden = !suggested;
    if (suggested) fix.textContent = suggested.label;
    // A suggestion that this photo can still follow has its own button.
    pointToHelp(help, first ? !suggested && first.help : !settled && take.help);
    const others = findings.filter((finding) => finding !== first);
    more.hidden = !others.length;
    more.querySelector("summary").textContent = t("ほかの提案（{count}）", { count: others.length });
    photoAdvice.listFindings(moreAdvice, others, openFix);
    const text = photoCheck.state(shown) === "waiting" ? t("写真を詳しく調べています。") : photoAdvice.compare(result, take.previous);
    if (progress.textContent !== text) progress.textContent = text;
  }

  function openEditor() {
    dialog.close();
    document.querySelector("#editor-title").focus({ preventScroll: true });
    editorWorkspace.scrollIntoView();
  }

  function openFix(value) {
    openEditor();
    photoAdvice.apply(value);
  }

  function draw(output) {
    if (!shown || !drawing || !dialog.open) return;
    Object.assign(picture, limitedSize(output.width, output.height, 1600));
    drawing.drawImage(output, 0, 0, picture.width, picture.height);
    picture.hidden = false;
    // A change of format, crop or adjustment can settle a suggestion.
    refreshAdvice();
  }

  function syncOutput(ready, shareable) {
    saveShot.disabled = !ready;
    shareShot.hidden = !shareable;
  }

  function showMessage(text, error) {
    message.textContent = text;
    message.toggleAttribute("data-error", error);
  }

  function open() {
    if (!shown || dialog.open) return;
    dialog.showModal();
    // The editor may have changed the photo while this was closed. A photo that is still loading is drawn once it is ready.
    if (!canvas.hidden) draw(canvas);
    title.focus();
    list.querySelector("input:checked").closest("label").scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  list.addEventListener("change", ({ target }) => editSource(listed[Number(target.value)]));
  saveShot.addEventListener("click", () => saveOutput());
  shareShot.addEventListener("click", () => shareOutput());
  back.addEventListener("click", open);
  fix.addEventListener("click", () => openFix(suggested));
  document.querySelector("#shot-adjust").addEventListener("click", openEditor);
  document.querySelector("#shot-retake").addEventListener("click", () => {
    const { mission } = shown.take;
    dialog.close();
    if (mission) openPracticeCamera(mission.genre, mission.intent, mission, true);
    else showView("camera", { retaking: true });
    startCamera();
  });

  return { add, show, draw, refreshAdvice, syncOutput, showMessage, open };
})();
