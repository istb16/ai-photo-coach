// Compare two versions of the runtime, first on a page without the headers for several cores and then on one with them.
const $ = (id) => document.getElementById(id);
const storage = "runtime-comparison";
const isolated = crossOriginIsolated;
const kinds = isolated ? [["1.26.0", 1], ["1.31.1", 1], ["1.26.0", 2], ["1.31.1", 2]] : [["1.26.0", 1], ["1.31.1", 1]];
const median = (values) => values.toSorted((first, second) => first - second)[values.length >> 1];
let lines = [];

function log(text) {
  lines.push(`${new Date().toLocaleTimeString("ja-JP")} ${text}`);
  $("log").textContent = lines.join("\n");
}

function time(runtime, threads) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(`/device/runtime-worker.js?runtime=${runtime}&threads=${threads}`, { type: "module" });
    const finish = (settle, value) => {
      clearTimeout(timeout);
      worker.terminate();
      settle(value);
    };
    const timeout = setTimeout(() => finish(reject, new Error("時間切れ")), 90000);
    worker.addEventListener("message", ({ data }) => data.times ? finish(resolve, data.times) : finish(reject, new Error(data.error)));
    worker.addEventListener("error", ({ message }) => finish(reject, new Error(`起動できません ${message ?? ""}`)));
  });
}

async function run() {
  $("start").hidden = true;
  const cases = kinds.map(([runtime, threads]) => ({ runtime, threads, detecting: [], outlining: [] }));
  // Go through them twice, the second time backwards, so that a phone that slows down does not favor one of them.
  const turns = [...cases, ...cases.toReversed()];
  for (const [turn, each] of turns.entries()) {
    $("message").textContent = `${isolated ? "後半" : "前半"}を測っています（${turn + 1}/${turns.length}）。画面を消さずにお待ちください。`;
    try {
      const times = await time(each.runtime, each.threads);
      each.detecting.push(...times.detecting);
      each.outlining.push(...times.outlining);
    } catch (error) {
      log(`${each.runtime}・${each.threads}コア: ${error.message}`);
    }
  }
  for (const { runtime, threads, detecting, outlining } of cases) {
    if (detecting.length) log(`${isolated ? "専用設定あり" : "専用設定なし"}・${runtime}・${threads}コア: 検出${Math.round(median(detecting))} 切り出し${Math.round(median(outlining))} ms`);
  }
}

$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("log").textContent); $("message").textContent = "記録をコピーしました。"; }
  catch { $("message").textContent = "コピーできませんでした。記録を長押しして選んでください。"; }
});

if (isolated) {
  lines = JSON.parse(localStorage.getItem(storage) ?? "[]");
  localStorage.removeItem(storage);
  run().then(() => {
    log("測定が終わりました");
    $("message").textContent = "終わりました。「記録をコピー」を押して、送ってください。";
  });
} else {
  $("start").addEventListener("click", async () => {
    log(navigator.userAgent);
    await run();
    localStorage.setItem(storage, JSON.stringify(lines));
    location.href = "/device/runtime.html";
  });
}
