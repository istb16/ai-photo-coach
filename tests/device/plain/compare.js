// Compare the app's detection as it was on 28 December with today's, in one go, so that the phone's state is the same.
const $ = (id) => document.getElementById(id);
const median = (values) => values.toSorted((first, second) => first - second)[values.length >> 1];
const lines = [];
const always = { besides: [] };
const photo = new Image();
const canvas = document.createElement("canvas");
canvas.width = canvas.height = 416;
const drawing = canvas.getContext("2d", { willReadFrequently: true });

function log(text) {
  lines.push(`${new Date().toLocaleTimeString("ja-JP")} ${text}`);
  $("log").textContent = lines.join("\n");
}

function ask(worker, message, expected, transfer = []) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("時間切れ")), 60000);
    worker.onmessage = ({ data }) => {
      clearTimeout(timeout);
      if (expected(data)) resolve(data);
      else reject(new Error(data.error ?? data.type));
    };
    worker.onerror = ({ message: reason }) => {
      clearTimeout(timeout);
      reject(new Error(`起動できません ${reason ?? ""}`));
    };
    if (message) worker.postMessage(message, transfer);
  });
}

async function timeApp(path) {
  const worker = new Worker(path, { type: "module" });
  const times = { detecting: [], outlining: [] };
  const look = async (outline) => {
    const startedAt = performance.now();
    drawing.drawImage(photo, 0, 0, 416, 416);
    const { buffer } = drawing.getImageData(0, 0, 416, 416).data;
    const content = { x: 0, y: 0, width: 416, height: 416 };
    await ask(worker, { type: "frame", buffer, content, findsFaces: false, outline, waitsForModels: true }, ({ type }) => type === "result", [buffer]);
    return performance.now() - startedAt;
  };
  try {
    await ask(worker, { type: "init" }, ({ type }) => type === "ready");
    for (let run = 0; run < 17; run += 1) {
      const detecting = await look(null);
      const outlining = await look(always);
      if (run < 5) continue;
      times.detecting.push(detecting);
      times.outlining.push(outlining);
    }
  } finally {
    worker.terminate();
  }
  return times;
}

async function timeModel(path) {
  const worker = new Worker(path, { type: "module" });
  try {
    return (await ask(worker, null, ({ times }) => times)).times;
  } finally {
    worker.terminate();
  }
}

$("start").addEventListener("click", async () => {
  $("start").hidden = true;
  log(navigator.userAgent);
  photo.src = "/guide-still-life.webp";
  await photo.decode();
  const cases = [
    { name: "12/28のアプリ", measure: () => timeApp("/device/old/detector-worker.js") },
    { name: "今のアプリ", measure: () => timeApp("/detector-worker.js") },
    { name: "切り出しのモデルだけ・届いた順に読む", measure: () => timeModel("/device/plain/model-worker.js") },
    { name: "切り出しのモデルだけ・まとめて渡す", measure: () => timeModel("/device/plain/model-worker.js?whole") },
  ];
  // Go through them twice, the second time backwards, so that a phone that slows down does not favor one of them.
  const turns = [...cases, ...cases.toReversed()];
  for (const [turn, { name, measure }] of turns.entries()) {
    $("message").textContent = `測っています（${turn + 1}/${turns.length}）。画面を消さずにお待ちください。`;
    try {
      const { detecting, outlining } = await measure();
      log(`${name}: ${detecting ? `検出${Math.round(median(detecting))} 切り出し込み` : ""}${Math.round(median(outlining))} ms`);
    } catch (error) {
      log(`${name}: ${error.message}`);
    }
  }
  log("測定が終わりました");
  $("message").textContent = "終わりました。「記録をコピー」を押して、送ってください。";
});
$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("log").textContent); $("message").textContent = "記録をコピーしました。"; }
  catch { $("message").textContent = "コピーできませんでした。記録を長押しして選んでください。"; }
});
