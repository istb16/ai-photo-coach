"use strict";

// The app starts in Japanese. The English guide and the language link open it with ?lang=en.
const appLanguage = new URLSearchParams(location.search).get("lang") === "en" ? "en" : "ja";
const translations = new Map();

if (appLanguage === "en") {
  document.documentElement.lang = "en";
  // Keep the Japanese page out of sight until the English text replaces it.
  document.documentElement.classList.add("translating");
  document.addEventListener("DOMContentLoaded", showPage);
}

function showPage() {
  document.documentElement.classList.remove("translating");
}

// The Japanese text is the key. Text without a translation stays in Japanese.
function t(text, values = {}) {
  return (translations.get(text) ?? text).replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder);
}

// For texts that keep both languages side by side instead of in messages-en.js.
function bilingual(japanese, english) {
  return appLanguage === "en" ? english : japanese;
}

function translatePage() {
  document.title = t(document.title);
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    const text = node.data.trim();
    // Links that name their own language keep their text.
    if (text && !node.parentElement.closest("body [lang]")) node.data = node.data.replace(text, () => t(text));
  }
  for (const name of ["alt", "aria-label", "placeholder"]) {
    for (const element of document.body.querySelectorAll(`[${name}]`)) {
      element.setAttribute(name, t(element.getAttribute(name)));
    }
  }
  document.querySelector("#header-guide").href = "/guides/en.html";
  const languageSwitch = document.querySelector("#language-switch");
  Object.assign(languageSwitch, { href: "/", lang: "ja", hreflang: "ja", textContent: "日本語" });
  // The scripts that follow can move focus, which needs a visible page.
  showPage();
}
