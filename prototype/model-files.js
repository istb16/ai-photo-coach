// The large files of the models and the runtime. The released app gets them from Cloudflare Pages, which has no limit on
// traffic, and scripts/model_host.py writes that address here. Without one, they come from beside the app.
const modelHost = "";

async function read(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Model file unavailable");
  return response.arrayBuffer();
}

// `path` starts at the root of the app. Some networks block the other host, so the app keeps its own copy too.
export async function fetchModelFile(path) {
  const own = new URL(path, import.meta.url);
  if (!modelHost) return read(own);
  try {
    return await read(new URL(path, modelHost));
  } catch {
    return read(own);
  }
}
