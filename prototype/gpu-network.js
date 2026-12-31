// Run a plain chain of 3×3 convolutions on the GPU, one square tile of a photo at a time.
//
// The weights file holds 16-bit floats. For each layer: weights [out][in][3][3], bias [out], and slopes [out] of the
// PReLU that follows, all padded with zeros to a multiple of four channels.
const group = 8;

// 16-bit floats to 32-bit, for GPUs without the 16-bit type.
function widen(half) {
  const result = new Float32Array(half.length);
  for (let i = 0; i < half.length; i += 1) {
    const h = half[i];
    const exponent = (h >> 10) & 31;
    const fraction = h & 1023;
    const size = exponent ? 2 ** (exponent - 15) * (1 + fraction / 1024) : 2 ** -24 * fraction;
    result[i] = h & 0x8000 ? -size : size;
  }
  return result;
}

const header = (half) => `${half ? "enable f16;\nalias F = f16; alias V = vec4<f16>; alias M = mat4x4<f16>;"
  : "alias F = f32; alias V = vec4<f32>; alias M = mat4x4<f32>;"}\n`;

// Each invocation works out four pixels in a row and four channels, so that each weight is read once for the four.
const convolution = ({ size, from, to, half, slopes }) => `${header(half)}
@group(0) @binding(0) var<storage, read> source: array<V>;
@group(0) @binding(1) var<storage, read> weights: array<M>;
@group(0) @binding(2) var<storage, read> extra: array<V>;
@group(0) @binding(3) var<storage, read_write> result: array<V>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let o = id.z;
  if (o >= ${to}u) { return; }
  let x = i32(id.x) * 4;
  var a = extra[o]; var b = a; var c = a; var d = a;
  var w = o * ${from * 9}u;
  let last = vec2i(${size - 1});
  for (var dy = -1; dy < 2; dy++) {
    let line = clamp(i32(id.y) + dy, 0, last.y) * ${size};
    let p0 = u32(line + max(x - 1, 0)) * ${from}u;
    let p1 = u32(line + x) * ${from}u;
    let p5 = u32(line + min(x + 4, last.x)) * ${from}u;
    for (var i = 0u; i < ${from}u; i++) {
      let v0 = source[p0 + i]; let v1 = source[p1 + i]; let v2 = source[p1 + ${from}u + i];
      let v3 = source[p1 + ${from * 2}u + i]; let v4 = source[p1 + ${from * 3}u + i]; let v5 = source[p5 + i];
      let l = weights[w]; let m = weights[w + 1u]; let r = weights[w + 2u];
      a += l * v0 + m * v1 + r * v2;
      b += l * v1 + m * v2 + r * v3;
      c += l * v2 + m * v3 + r * v4;
      d += l * v3 + m * v4 + r * v5;
      w += 3u;
    }
  }
  ${slopes ? `let s = extra[${to}u + o];
  a = max(a, V(0)) + s * min(a, V(0)); b = max(b, V(0)) + s * min(b, V(0));
  c = max(c, V(0)) + s * min(c, V(0)); d = max(d, V(0)) + s * min(d, V(0));` : ""}
  let at = (id.y * ${size}u + id.x * 4u) * ${to}u + o;
  result[at] = a; result[at + ${to}u] = b; result[at + ${to * 2}u] = c; result[at + ${to * 3}u] = d;
}`;

// What goes in and comes out.
const ends = {
  // Finer detail: three channels in, 4×4 finer pixels out as a change to the photo. They are averaged to `finer` × `finer`.
  finer: ({ size, half, finer }) => ({
    pack: `${header(half)}
@group(0) @binding(0) var<storage, read> photo: array<u32>;
@group(0) @binding(1) var<storage, read_write> result: array<V>;
@compute @workgroup_size(${group}, ${group}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = id.y * ${size}u + id.x;
  result[at] = V(vec4f(unpack4x8unorm(photo[at]).rgb, 0));
}`,
    unpack: `${header(half)}
@group(0) @binding(0) var<storage, read> photo: array<u32>;
@group(0) @binding(1) var<storage, read> source: array<V>;
@group(0) @binding(2) var<storage, read_write> result: array<u32>;
@compute @workgroup_size(${group}, ${group}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = id.y * ${size}u + id.x;
  let base = unpack4x8unorm(photo[at]).rgb;
  for (var y = 0u; y < ${finer}u; y++) { for (var x = 0u; x < ${finer}u; x++) {
    var sum = vec3f(0);
    for (var v = 0u; v < ${4 / finer}u; v++) { for (var u = 0u; u < ${4 / finer}u; u++) {
      let k = (y * ${4 / finer}u + v) * 4u + x * ${4 / finer}u + u;
      for (var c = 0u; c < 3u; c++) { let n = c * 16u + k; sum[c] += f32(source[at * 12u + n / 4u][n % 4u]); }
    } }
    let color = base + sum / ${(4 / finer) ** 2}.0;
    result[(id.y * ${finer}u + y) * ${size * finer}u + id.x * ${finer}u + x] = pack4x8unorm(vec4f(color, 1));
  } }
}`,
  }),
  // 2×2 pixels of the photo in one place, and how strong the noise is. Out comes a change to the photo.
  clean: ({ size, half }) => ({
    pack: `${header(half)}
@group(0) @binding(0) var<storage, read> photo: array<u32>;
@group(0) @binding(1) var<storage, read_write> result: array<V>;
@group(0) @binding(2) var<uniform> noise: vec4f;
@compute @workgroup_size(${group}, ${group}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = id.y * ${size * 4}u + id.x * 2u;
  let p = mat4x4f(unpack4x8unorm(photo[at]), unpack4x8unorm(photo[at + 1u]),
    unpack4x8unorm(photo[at + ${size * 2}u]), unpack4x8unorm(photo[at + ${size * 2 + 1}u]));
  let t = transpose(p);
  let to = (id.y * ${size}u + id.x) * 4u;
  result[to] = V(t[0]); result[to + 1u] = V(t[1]); result[to + 2u] = V(t[2]); result[to + 3u] = V(vec4f(noise.x, 0, 0, 0));
}`,
    unpack: `${header(half)}
@group(0) @binding(0) var<storage, read> photo: array<u32>;
@group(0) @binding(1) var<storage, read> source: array<V>;
@group(0) @binding(2) var<storage, read_write> result: array<u32>;
fn change(at: u32, by: vec4f) { result[at] = pack4x8unorm(unpack4x8unorm(photo[at]) + by); }
@compute @workgroup_size(${group}, ${group}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let start = (id.y * ${size}u + id.x) * 3u;
  let at = id.y * ${size * 4}u + id.x * 2u;
  let t = transpose(mat4x4f(vec4f(source[start]), vec4f(source[start + 1u]), vec4f(source[start + 2u]), vec4f(0)));
  change(at, t[0]); change(at + 1u, t[1]);
  change(at + ${size * 2}u, t[2]); change(at + ${size * 2 + 1}u, t[3]);
}`,
  }),
};

export async function openGPU() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return null;
  const half = adapter.features.has("shader-f16");
  const device = await adapter.requestDevice({ requiredFeatures: half ? ["shader-f16"] : [] });
  return { device, half };
}

// `layers` is a list of [channels in, channels out, has slopes]. `size` is the side of the network's grid,
// a multiple of 16.
export async function createNetwork({ device, half }, { weights, layers, end, size, finer = 1 }) {
  const S = GPUBufferUsage;
  const cell = half ? 8 : 16; // bytes of four values
  const across = end === "clean" ? size * 2 : size;
  const outAcross = end === "clean" ? across : size * finer;
  const buffer = (bytes, usage) => device.createBuffer({ size: bytes, usage });
  const filled = (values) => {
    const data = half ? values : widen(values);
    const made = buffer(data.byteLength, S.STORAGE | S.COPY_DST);
    device.queue.writeBuffer(made, 0, data);
    return made;
  };
  const widest = Math.max(...layers.flatMap(([from, to]) => [from, to])) / 4;
  const grids = [0, 1].map(() => buffer(size * size * widest * cell, S.STORAGE));
  const photo = buffer(across * across * 4, S.STORAGE | S.COPY_DST);
  const result = buffer(outAcross * outAcross * 4, S.STORAGE | S.COPY_SRC);
  const reading = buffer(outAcross * outAcross * 4, S.MAP_READ | S.COPY_DST);
  const noise = buffer(16, S.UNIFORM | S.COPY_DST);

  const pipelines = new Map();
  const pipeline = (code) => {
    if (!pipelines.has(code)) {
      pipelines.set(code, device.createComputePipelineAsync({
        layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" },
      }));
    }
    return pipelines.get(code);
  };
  const step = async (code, resources, counts) => {
    const made = await pipeline(code);
    return { pipeline: made, counts, bindings: device.createBindGroup({
      layout: made.getBindGroupLayout(0), entries: resources.map((item, binding) => ({ binding, resource: { buffer: item } })),
    }) };
  };

  const groups = [Math.ceil(size / group), Math.ceil(size / group)];
  const { pack, unpack } = ends[end]({ size, half, finer });
  const steps = [step(pack, end === "clean" ? [photo, grids[0], noise] : [photo, grids[0]], groups)];
  let offset = 0;
  layers.forEach(([from, to, slopes], index) => {
    const count = from * to * 9;
    const layer = weights.subarray(offset, offset + count);
    offset += count;
    const extra = weights.subarray(offset, offset + to * (slopes ? 2 : 1));
    offset += extra.length;
    // Each 4×4 matrix holds, column by column, what one input channel gives to four output channels.
    const ordered = new Uint16Array(count);
    const [ins, outs] = [from / 4, to / 4];
    for (let o = 0, at = 0; o < outs; o += 1) {
      for (let y = 0; y < 3; y += 1) for (let i = 0; i < ins; i += 1) for (let x = 0; x < 3; x += 1) {
        for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) {
          ordered[at + c * 4 + r] = layer[(((o * 4 + r) * from + i * 4 + c) * 3 + y) * 3 + x];
        }
        at += 16;
      }
    }
    steps.push(step(convolution({ size, from: ins, to: outs, half, slopes }),
      [grids[index % 2], filled(ordered), filled(extra), grids[(index + 1) % 2]],
      [Math.ceil(size / 16), Math.ceil(size / 4), Math.ceil(outs / 4)]));
  });
  const last = grids[layers.length % 2];
  steps.push(step(unpack, [photo, last, result], groups));
  const ready = await Promise.all(steps);

  return {
    across, outAcross,
    // One tile of RGBA pixels, `across` on each side. Resolves with RGBA pixels, `outAcross` on each side.
    async run(pixels, level = 0) {
      device.queue.writeBuffer(photo, 0, pixels);
      device.queue.writeBuffer(noise, 0, new Float32Array([level, 0, 0, 0]));
      const commands = device.createCommandEncoder();
      const pass = commands.beginComputePass();
      for (const { pipeline: made, bindings, counts } of ready) {
        pass.setPipeline(made);
        pass.setBindGroup(0, bindings);
        pass.dispatchWorkgroups(...counts);
      }
      pass.end();
      commands.copyBufferToBuffer(result, 0, reading, 0, reading.size);
      device.queue.submit([commands.finish()]);
      await reading.mapAsync(GPUMapMode.READ);
      const copy = new Uint8ClampedArray(reading.getMappedRange().slice(0));
      reading.unmap();
      return copy;
    },
  };
}
