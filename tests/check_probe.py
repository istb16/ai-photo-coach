"""Temporary: repeat the real run of the repairs, with one and with two threads."""
import time
from concurrent.futures import ThreadPoolExecutor
import check_photo_repair as repair
from browser_support import open_browser, parse_arguments

WATCH = """
    window.stages = [];
    const began = performance.now();
    new BroadcastChannel("probe").onmessage = ({data}) => stages.push(`${Math.round(performance.now() - began)} ${data}`);
    const Plain = window.Worker;
    window.Worker = class extends Plain {
        constructor(file, options) {
            super(file, file === "repair-worker.js" ? {...options, name: "NAME"} : options);
            stages.push(`${Math.round(performance.now() - began)} new ${file}`);
            this.addEventListener("message", ({data}) => stages.push(`${Math.round(performance.now() - began)} got ${data.type} from ${file}`));
            this.addEventListener("error", (event) => stages.push("error " + event.message));
        }
        terminate() { stages.push(`${Math.round(performance.now() - began)} ended`); super.terminate(); }
    };
"""


def run(args, name, until):
    times, bad, pages = [], [], []
    plain = repair.open_page

    def open_page(browser, url, image, simulated=True):
        page = browser.new_page(**repair.PHONE)
        page.add_init_script(WATCH.replace("NAME", name))
        pages.append(page)
        browser_like = type("One", (), {"new_page": lambda self, **_: page})()
        return plain(browser_like, url, image, simulated)

    while time.time() < until:
        try:
            with open_browser(args.browser) as browser:
                while time.time() < until:
                    began = time.time()
                    try:
                        CHECK(open_page, browser, args.url)
                        times.append(round(time.time() - began, 1))
                    except Exception as error:
                        try:
                            stages = pages[-1].evaluate("stages.slice(-14)")
                        except Exception as gone:
                            stages = str(gone)[:80]
                        bad.append((str(error)[:120], stages))
                        break
        except Exception as error:
            bad.append(str(error)[:90])
    return f"{name}: {len(times)} good runs {sorted(times)}, bad {bad}"


def CHECK(open_page, browser, url):
    scope = dict(repair.check_real_run.__globals__, open_page=open_page)
    type(repair.check_real_run)(repair.check_real_run.__code__, scope)(browser, url)


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    with ThreadPoolExecutor(3) as pool:
        for name in ("two", "one"):
            until = time.time() + 200
            for line in [job.result() for job in [pool.submit(run, args, name, until) for _ in range(3)]]:
                print("PROBE", line, flush=True)
