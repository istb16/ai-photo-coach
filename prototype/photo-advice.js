"use strict";

// Show what the closer look at a photo found, and hand a suggested value to the matching tool.
const photoAdvice = (() => {
  const panel = document.querySelector("#tool-advice");
  const status = document.querySelector("#advice-status");
  const list = document.querySelector("#advice-list");
  const start = document.querySelector("#check-photo");
  const groups = [
    { title: t("この写真のまま直せること"), includes: ({ fix }) => fix },
    { title: t("撮り直すと良くなること"), includes: ({ fix }) => !fix },
  ];

  // The findings for a photo as it is framed and adjusted now, or null until it has been checked.
  function review(source) {
    if (!source) return null;
    const { fit, position } = settings(source);
    const framing = mode === "original" ? { fit: "contain" } : { fit, position };
    return photoCheck.review(source, { ...framing, ratio: selectedOutputRatio() }, photoAdjustments.get(source));
  }

  // Nothing is saved here. The editor shows the result, and the person keeps it, changes it or puts it back.
  function apply({ tool, change }) {
    openTool(tool);
    if (tool === "framing") changeFraming(change);
    else photoAdjustments.suggest(change);
    showStatus(t("提案の値を入れました。仕上がりを見ながら、ここで変えられます。"));
    const control = tool === "framing" ? framing.querySelector(":checked")
      : document.querySelector(tool === "level" ? "#straighten" : "#brightness");
    control.focus({ preventScroll: true });
  }

  function listFindings(container, findings, onFix = apply) {
    container.replaceChildren(...groups.flatMap(({ title, includes }) => {
      const items = findings.filter(includes);
      if (!items.length) return [];
      const heading = document.createElement("h3");
      heading.textContent = title;
      const rows = document.createElement("ul");
      rows.append(...items.map(({ text, fix, help }) => {
        const row = document.createElement("li");
        const description = document.createElement("span");
        description.textContent = text;
        row.append(description);
        row.append(fix ? button(fix.label, () => onFix(fix)) : helpLink(help));
        return row;
      }));
      return [heading, rows];
    }));
  }

  // Tell whether following the previous photo's advice worked. Say nothing when the new photo cannot show it.
  function compare(result, previous) {
    const before = review(previous)?.findings.find(({ fix }) => !fix);
    if (!result || !before) return "";
    if (result.findings.some(({ name }) => name === before.name)) return t("前の写真と同じ点が残っています。");
    if (result.judged[before.name] !== 0 || result.findings.some(({ aim }) => aim === before.aim)) return "";
    const { fixed } = photoSuggestions[before.name] ?? suggestions[before.name];
    return t("前の写真より良くなった点：{result}", { result: fixed });
  }

  function refresh() {
    if (panel.hidden) return;
    const source = activeSource();
    const ready = Boolean(source && photo?.image.naturalWidth);
    const state = ready ? photoCheck.state(source) : "none";
    const result = state === "done" ? review(source) : null;
    start.hidden = state !== "none";
    start.disabled = !ready;
    listFindings(list, result?.findings ?? []);
    const message = state === "none" ? t("写真を端末の中で調べて、直し方と撮り直し方を提案します。自動検出がオンなら、初回に約20 MBを取得します。")
      : state === "waiting" ? t("写真を詳しく調べています。")
        : !result ? t("この写真は調べられませんでした。") : result.findings.length ? "" : t("気になる点は見つかりませんでした。");
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
  }

  start.addEventListener("click", () => {
    photoCheck.check(activeSource(), { genre: "auto", findsSubjects: cameraOptions.detection, guided: false });
    refresh();
  });
  photoCheck.onChange((source) => {
    shotReview.refreshAdvice();
    // The look depends on what is in the photo, so finish it again.
    if (photoAdjustments.get(source).look !== "none") photoAdjustments.redraw(source);
    if (source === activeSource()) refresh();
  });

  return { review, apply, listFindings, compare, refresh };
})();
