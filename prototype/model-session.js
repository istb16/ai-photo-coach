import { fetchModelFile } from "./model-files.js";

const probe = new BroadcastChannel("probe");

// Load one of the models and return a function that runs it. `read` gets the outputs by name, only until it returns.
// A large model comes as several files.
export async function loadModel(ort, ...files) {
  const parts = await Promise.all(files.map((file) => fetchModelFile(`/models/${file}`)));
  probe.postMessage(`fetched ${files[0]}`);
  const model = new Uint8Array(await new Blob(parts).arrayBuffer());
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });

  probe.postMessage(`created ${files[0]}`);

  return async function run(input, read) {
    let outputs;
    try {
      outputs = await session.run({ [session.inputNames[0]]: input });
      probe.postMessage(`ran ${files[0]}`);
      return read(outputs);
    } finally {
      input.dispose();
      if (outputs) {
        for (const tensor of Object.values(outputs)) tensor.dispose();
      }
    }
  };
}

// The output of a model that has only one.
export function onlyOutput(outputs) {
  return Object.values(outputs)[0];
}
