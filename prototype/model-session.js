// Load one of the models and return a function that runs it. `read` gets the outputs by name, only until it returns.
export async function loadModel(ort, file) {
  const url = new URL(`./models/${file}`, import.meta.url).href;
  const session = await ort.InferenceSession.create(url, { executionProviders: ["wasm"] });

  return async function run(input, read) {
    let outputs;
    try {
      outputs = await session.run({ [session.inputNames[0]]: input });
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
