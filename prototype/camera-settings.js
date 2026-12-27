"use strict";

// The sheet with the optional camera features. Its switches are remembered for the next visit.
const cameraSettings = (() => {
  const sheet = document.querySelector("#camera-settings");
  const form = sheet.querySelector("form");
  const inputs = Array.from(form.querySelectorAll("input"));
  const options = {};
  const saved = savedChoices.get("camera");

  function read() {
    for (const { name, checked } of inputs) options[name] = checked;
  }

  for (const input of inputs) {
    if (typeof saved[input.name] === "boolean") input.checked = saved[input.name];
  }
  read();

  form.addEventListener("change", () => {
    read();
    savedChoices.save("camera", options);
  });
  form.addEventListener("reset", () => {
    // The inputs return to their defaults after this event.
    setTimeout(() => form.dispatchEvent(new Event("change")));
  });
  sheet.addEventListener("click", ({ target }) => {
    // The sheet has no padding of its own, so only its backdrop is a direct target.
    if (target === sheet) sheet.close();
  });

  return {
    options,
    isOpen: () => sheet.open,
    open() {
      sheet.showModal();
      sheet.querySelector("h2").focus();
    },
    onChange: (action) => form.addEventListener("change", action),
    onClose: (action) => sheet.addEventListener("close", action),
    showTool: (name, available) => { form.querySelector(`[name="${name}"]`).closest("label").hidden = !available; },
  };
})();
