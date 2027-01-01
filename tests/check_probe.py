"""Temporary: where does a worker for the repairs stop in WebKit?"""
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from browser_support import open_browser, parse_arguments

CODE = """async ({name, kinds}) => {
    const side = 480;
    const stages = [];
    const start = performance.now();
    const channel = new BroadcastChannel("probe");
    channel.onmessage = ({data}) => stages.push(`${Math.round(performance.now() - start)} ${data}`);
    const worker = new Worker("repair-worker.js", {type: "module", name});
    worker.onerror = (event) => stages.push("error " + event.message);
    const picture = () => { const data = new Uint8Array(side * side * 4); for (let i = 0; i < data.length; i += 1) data[i] = (i * 7919) % 251; return data.buffer; };
    let result = "done";
    for (const type of kinds) {
        const marks = new Uint8Array(side * side).fill(1, side * 200 + 100, side * 200 + 200).buffer;
        const answer = await Promise.race([new Promise((resolve) => {
            worker.onmessage = ({data}) => resolve(data.type);
            worker.postMessage({type, buffer: type === "scratches" ? new Uint8Array(side * side).buffer : picture(), marks, guided: true, width: side, height: side});
        }), new Promise((resolve) => setTimeout(() => resolve("HANG"), 15000))]);
        stages.push(`${Math.round(performance.now() - start)} ${type} ${answer}`);
        if (answer !== "done") { result = answer; break; }
    }
    worker.terminate();
    channel.close();
    return {result, isolated: crossOriginIsolated, ms: Math.round(performance.now() - start), stages};
}"""


def run(args, name, kinds, until):
    results = []
    with open_browser(args.browser) as browser:
        while time.time() < until:
            page = browser.new_page()
            page.goto(args.url)
            found = page.evaluate(CODE, {"name": name, "kinds": kinds})
            page.close()
            results.append(found["ms"])
            if found["result"] != "done" or len(results) == 1:
                print(name, kinds, found, flush=True)
    return f"{name} {kinds}: {len(results)} runs, {sum(ms > 15000 for ms in results)} stuck, {sorted(results)}"


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    every = ["scratches", "fill", "colors"]
    limit = float(sys.argv[sys.argv.index("--seconds") + 1]) if "--seconds" in sys.argv else 75
    with ThreadPoolExecutor(3) as pool:
        for name, kinds in (("two", every), ("one", every), ("two", ["colors"])):
            until = time.time() + limit
            for line in [job.result() for job in [pool.submit(run, args, name, kinds, until) for _ in range(3)]]:
                print(line, flush=True)
