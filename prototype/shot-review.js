"use strict";

// Right after a capture, show the photo large with one note, and keep earlier takes to choose from.
const shotReview = (() => {
  const dialog = document.querySelector("#shot-review");
  const title = document.querySelector("#shot-title");
  const picture = document.querySelector("#shot-picture");
  const drawing = picture.getContext("2d");
  const note = document.querySelector("#shot-note");
  const message = document.querySelector("#shot-status");
  const choice = document.querySelector("#shot-choice");
  const list = document.querySelector("#shot-list");
  const saveShot = document.querySelector("#shot-save");
  const shareShot = document.querySelector("#shot-share");
  const back = document.querySelector("#shot-back");
  const thumbnails = [];
  let shown = null;
  let listed = null;

  // Photos taken in a row share one list, so a retake never replaces an earlier photo.
  function add(source) {
    const shots = singleSource?.take?.shots ?? [];
    source.take.shots = shots;
    shots.push(source);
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
    note.textContent = take.note;
    choice.hidden = take.shots.length < 2;
    listShots(take.shots);
    list.querySelectorAll("input")[take.shots.indexOf(source)].checked = true;
  }

  function draw(output) {
    if (!shown || !drawing) return;
    Object.assign(picture, limitedSize(output.width, output.height, 1600));
    drawing.drawImage(output, 0, 0, picture.width, picture.height);
    picture.hidden = false;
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
    title.focus();
    list.querySelector("input:checked").closest("label").scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  list.addEventListener("change", ({ target }) => editSource(listed[Number(target.value)]));
  saveShot.addEventListener("click", () => saveOutput());
  shareShot.addEventListener("click", () => shareOutput());
  back.addEventListener("click", open);
  document.querySelector("#shot-adjust").addEventListener("click", () => {
    dialog.close();
    document.querySelector("#editor-title").focus({ preventScroll: true });
    editorWorkspace.scrollIntoView();
  });
  document.querySelector("#shot-retake").addEventListener("click", () => {
    const { mission } = shown.take;
    dialog.close();
    if (mission) openPracticeCamera(mission.genre, mission.intent, mission, true);
    else showView("camera", { retaking: true });
    startCamera();
  });

  return { add, show, draw, syncOutput, showMessage, open };
})();
