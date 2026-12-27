"use strict";

// Small DOM helpers shared by the editor, camera, practice and receipt views.
const arrowSteps = {
  ArrowLeft: { x: -0.04, y: 0 },
  ArrowRight: { x: 0.04, y: 0 },
  ArrowUp: { x: 0, y: -0.04 },
  ArrowDown: { x: 0, y: 0.04 },
};

function button(label, action, disabled = false, className = "secondary") {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.disabled = disabled;
  element.addEventListener("click", action);
  return element;
}

// Open the section of the advice guide that shows how to follow a suggestion, in a tab of its own.
function pointToHelp(link, topic) {
  link.hidden = !topic;
  if (topic) link.href = `/guides/advice-${appLanguage}.html#tip-${topic}`;
}

function helpLink(topic) {
  const link = document.createElement("a");
  link.className = "help-link";
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = t("やり方を見る");
  pointToHelp(link, topic);
  return link;
}

function radioOption(name, value, text, checked) {
  const label = document.createElement("label");
  const option = document.createElement("input");
  option.type = "radio";
  option.name = name;
  option.value = value;
  option.checked = checked;
  const caption = document.createElement("span");
  caption.textContent = text;
  label.append(option, caption);
  return label;
}

// Position of a pointer event as fractions of the element's displayed size.
function pointWithin(element, { clientX, clientY }) {
  const bounds = element.getBoundingClientRect();
  return { x: (clientX - bounds.left) / bounds.width, y: (clientY - bounds.top) / bounds.height };
}

function onFilesChosen(input, use) {
  input.addEventListener("change", () => {
    const files = Array.from(input.files);
    // Clear the value so choosing the same file again still fires a change event.
    input.value = "";
    if (files.length) use(files);
  });
}
