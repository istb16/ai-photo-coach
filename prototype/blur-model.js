import { loadModel } from "./model-session.js";

// Tell whether a dark photo is blurred. The model gives each part of the photo a value above 0 when it looks blurred,
// and how much there is to see in it. docs/verification/photo-review.md has the photos the limits were chosen on.
const smallestSide = 112;
const enoughToSee = 0.25;
const fewestParts = 6;

export async function createBlurModel(ort) {
  const run = await loadModel(ort, "blur.0833b340.onnx");

  // The value of the middle part, so that a soft background or one moving thing does not decide. Null cannot tell.
  function measure(luma, width, height) {
    if (Math.min(width, height) < smallestSide) return null;
    const input = new ort.Tensor("float32", luma.map((value) => value / 255), [1, 1, height, width]);
    return run(input, ({ blur, weight }) => {
      const parts = blur.data.filter((_, index) => weight.data[index] > enoughToSee).sort();
      return parts.length < fewestParts ? null : parts[Math.floor((parts.length - 1) / 2)];
    });
  }

  return { measure };
}
