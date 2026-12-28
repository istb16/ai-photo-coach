// Compare boxes given as left, top, width and height. The models in the detection worker share this.
export function sharedArea(a, b) {
  const width = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  return width * height;
}

// The area that both boxes cover, as a share of the area that at least one covers.
export function overlap(a, b) {
  const shared = sharedArea(a, b);
  return shared / (a.width * a.height + b.width * b.height - shared);
}
