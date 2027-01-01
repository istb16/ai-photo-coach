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
    times, bad = [], []
    while time.time() < until:
        try:
            with open_browser(args.browser) as browser:
                while time.time() < until:
                    page = browser.new_page()
                    page.goto(args.url)
                    found = page.evaluate(CODE, {"name": name, "kinds": kinds})
                    page.close()
                    times.append(found["ms"])
                    if found["result"] != "done":
                        bad.append("stuck after " + str(found["stages"][-3:]))
        except Exception as error:
            bad.append(str(error)[:90])
    return f"{name} {kinds}: {len(times)} runs, median {sorted(times)[len(times) // 2]} ms, bad {bad}"


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    with ThreadPoolExecutor(3) as pool:
        for name in ("two", "one", "two", "one"):
            until = time.time() + 75
            for line in [job.result() for job in [pool.submit(run, args, name, ["colors"], until) for _ in range(3)]]:
                print("PROBE", line, flush=True)
