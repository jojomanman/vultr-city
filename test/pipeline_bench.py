"""How many controller decisions per second ARRIVE from Vultr Serverless when requests overlap, and how old each one is.

One call takes several hundred ms, so one at a time is 1-3 decisions/s. Sent every `gap` seconds with up to `lanes` in
flight, they arrive at about 1/gap per second, each one latency old. Prints arrivals/s, latency and errors per setting.
  python3 test/pipeline_bench.py [seconds]
"""
import statistics
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import driver

LINE = "foot, pistol in hand | free A 30 L 4 R 12 | v 3.1 | turning no | ok | route slightly right 12 deg, 23 m, closing | go there"


def run(lanes, gap, secs, model="deepseek-v4.1-flash-1017"):
    done, errors, live, lock = [], [], threading.Semaphore(lanes), threading.Lock()

    def one():
        t = time.monotonic()
        try:
            inputs, _, _ = driver.flash(model, LINE, False)
            with lock:
                done.append((time.monotonic(), time.monotonic() - t, inputs["raw"]))
        except Exception as e:
            with lock:
                errors.append(f"{type(e).__name__}: {str(e)[:60]}")
        finally:
            live.release()

    t0, skipped = time.monotonic(), 0
    while time.monotonic() - t0 < secs:
        if live.acquire(blocking=False):
            threading.Thread(target=one, daemon=True).start()
        else:
            skipped += 1
        time.sleep(gap)
    time.sleep(1.5)
    lat = sorted(d[1] for d in done)
    print({"lanes": lanes, "gap_ms": int(gap * 1000), "arrived_per_s": round(len([d for d in done if d[0] - t0 < secs]) / secs, 1),
           "latency_ms": {"p50": int(statistics.median(lat) * 1000), "p90": int(lat[int(len(lat) * 0.9)] * 1000)} if lat else None,
           "errors": len(errors), "first_error": errors[:1], "lanes_full": skipped, "answers": sorted({d[2] for d in done})[:4]}, flush=True)


if __name__ == "__main__":
    secs = float(sys.argv[1]) if len(sys.argv) > 1 else 10
    for lanes, gap in ((1, 0.05), (8, 0.1), (16, 0.05)):
        run(lanes, gap, secs)
