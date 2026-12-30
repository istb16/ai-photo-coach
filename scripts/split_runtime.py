"""Split the ONNX Runtime WASM file into parts that browsers cache separately, each at most 5 MB.

prototype/detector-worker.js joins them again. Run this after updating ONNX Runtime, with the file from the
npm package, then list the parts in detector-worker.js, firebase.json (scripts/model_host.py uploads what is listed there) and tests/check_photo_privacy.py. Copy the two .mjs
files beside them, with names that end in .isolated.mjs. prototype/THIRD-PARTY.md says why.

    python3 scripts/split_runtime.py ort-wasm-simd-threaded.wasm 1.31.1
"""
import argparse
import hashlib
from pathlib import Path

LARGEST = 5_000_000
RUNTIME = Path(__file__).resolve().parents[1] / "prototype/vendor/onnxruntime"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    parser.add_argument("version")
    args = parser.parse_args()
    source = args.source.read_bytes()
    count = -(-len(source) // LARGEST)
    size = -(-len(source) // count)
    for index in range(count):
        part = RUNTIME / args.version / f"{args.source.stem}.{index + 1}.bin"
        part.write_bytes(source[index * size:(index + 1) * size])
        print(f"{part.name}: {part.stat().st_size} bytes")
    print(f"Joined SHA-256 {hashlib.sha256(source).hexdigest()}")


if __name__ == "__main__":
    main()
