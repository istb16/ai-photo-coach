"use strict";

// Small DOM helpers shared by the editor, camera, practice and receipt views.
const arrowSteps = {
  ArrowLeft: { x: -0.04, y: 0 },
  ArrowRight: { x: 0.04, y: 0 },
  ArrowUp: { x: 0, y: -0.04 },
  ArrowDown: { x: 0, y: 0.04 },
};

// Change a message only when it says something new, since screen readers read every change.
function showText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function button(label, action, disabled = false, className = "secondary") {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.disabled = disabled;
  element.addEventListener("click", action);
  return element;
}

// Scroll a row of buttons sideways, and nothing else, until one is in it with part of the next one.
function showInRow(item) {
  const row = item.parentElement;
  const place = item.getBoundingClientRect();
  const view = row.getBoundingClientRect();
  const beside = 40;
  if (place.left < view.left + beside) row.scrollLeft += place.left - view.left - beside;
  else if (place.right > view.right - beside) row.scrollLeft += place.right - view.right + beside;
}

// Fade the side of a row where more buttons wait.
function markRowEnds(row) {
  row.toggleAttribute("data-before", row.scrollLeft > 1);
  row.toggleAttribute("data-after", row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
}

// Draw the strength of a choice, from 0 to 100, as a ring around its picture.
function showStrength(option, strength) {
  const label = option.parentElement;
  label.toggleAttribute("data-strength", strength > 0);
  label.style.setProperty("--strength", strength);
}

for (const row of document.querySelectorAll(".tool-tabs, .button-row")) {
  row.addEventListener("scroll", () => markRowEnds(row), { passive: true });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => markRowEnds(row)).observe(row);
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
