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
