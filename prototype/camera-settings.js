"use strict";

// Remember choices such as the photo format and camera options in this browser.
// Photos and entered text are never stored. Without storage, choices last until the page closes.
const savedChoices = (() => {
  const key = "ai-photo-coach-choices";
  let values = {};
  try {
    values = JSON.parse(localStorage.getItem(key)) ?? {};
  } catch {
    // Storage can be unavailable, and an unreadable value falls back to the defaults.
  }

  return {
    get: (name) => values[name] ?? {},
    save(name, choice) {
      values = { ...values, [name]: choice };
      try {
        localStorage.setItem(key, JSON.stringify(values));
      } catch {
        // The current page still uses the new choice.
      }
    },
  };
})();

// Select a stored value only while the app still offers it.
function checkSavedOption(container, name, value) {
  const option = Array.from(container.querySelectorAll(`[name="${name}"]`)).find((input) => input.value === value);
  if (option) option.checked = true;
}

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
    showZoom: (available) => { form.querySelector('[name="zoom"]').closest("label").hidden = !available; },
  };
})();
