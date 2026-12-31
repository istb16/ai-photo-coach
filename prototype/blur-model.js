import { loadModel } from "./model-session.js";

// Tell whether a photo is blurred. The model gives each part of the photo a value, higher when it looks more blurred, and
// how much there is to see in it. docs/verification/photo-review.md has the photos the limits were chosen on.
const smallestSide = 112;
const enoughToSee = 0.1;
const fewestParts = 6;
const shareToSee = 0.1;
const shareBlurred = 0.8;
// Sharp bright photos, of fur or water for example, are taken for blurred more easily.
const darkPhoto = 80;
const surelyBlurred = { dark: 0.7, bright: 1.3 };

export async function createBlurModel(ort) {
  const run = await loadModel(ort, "blur.df3361c8.onnx");

  // Above 0 when most of the parts that can be judged surely look blurred, so that a soft background or one moving thing
  // does not decide. Null cannot tell, because too little of the photo can be judged.
  function measure(luma, width, height) {
    if (Math.min(width, height) < smallestSide) return null;
    const darkPixels = luma.reduce((count, value) => count + (value < darkPhoto), 0);
    const limit = darkPixels > luma.length / 2 ? surelyBlurred.dark : surelyBlurred.bright;
    const input = new ort.Tensor("float32", luma.map((value) => value / 255), [1, 1, height, width]);
    return run(input, ({ blur, weight }) => {
      const parts = blur.data.filter((_, index) => weight.data[index] > enoughToSee).sort();
      if (parts.length < Math.max(fewestParts, shareToSee * blur.data.length)) return null;
      return parts[Math.floor((parts.length - 1) * (1 - shareBlurred))] - limit;
    });
  }

  return { measure };
}
