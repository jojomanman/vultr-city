"""Jev as the pad controller, measured: how often its six characters are sane, and how many answers a second it gives.

`shots` prints worked examples for driver.SHOTS from a small reference pad policy (a teacher for the few-shot turns
only; in the game nothing but the model's own answer reaches the pad). `score` asks Jev unseen state lines and counts
answers whose turn side, move sign and action button agree with the reference. `rate` measures answers/s with N calls
in flight. The state-line wording here must stay the same as sim.sense() in static/sim.js.

  CITY_JEV_URL=http://127.0.0.1:18132 python3 test/jev_bench.py shots|score|rate
  python3 test/jev_bench.py score deepseek-v4.1-flash-1017   # the same lines to the flash controller
"""
import random
import sys
import threading
import time
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import driver

FLASH = sys.argv[2] if len(sys.argv) > 2 else ""   # a Vultr model name scores that model instead of Jev


def side(b):
    a = abs(b)
    if a < 3:
        return "ahead"
    return ("slightly " if a < 10 else "" if a < 40 else "hard " if a < 90 else "behind ") + ("right" if b > 0 else "left") + f" {a} deg"


def turn(b):
    a = abs(b)
    k = 0 if a < 3 else 1 if a < 10 else 2 if a < 40 else 3 if a < 90 else 4
    return 5 + (k if b > 0 else -k)


def head(who, free, v, w, stuck, b, d, closing):
    spin = "no" if abs(w) < 10 else f"{'right' if w > 0 else 'left'} {abs(w)}"
    return (f"{who} | free {free[0]} {free[1]} {free[2]} | v {v:.1f} | turning {spin} | {f'STUCK {stuck} s' if stuck else 'ok'}"
            f" | route {side(b)}, {d} m, {'closing' if closing else 'not closing'} | turn_needed_deg {b} | ")


def foot(R):
    """One on-foot state line and the reference answer to it."""
    mode, wpn = R.choice(["go", "go", "go", "enter", "enter", "fists", "fists", "gun", "gun", "gun", "grenade"]), R.choice(["fists", "pistol", "rifle"])
    b = R.choice([0, R.randint(-9, 9), R.randint(-40, 40), R.randint(-180, 180)])
    d, stuck = R.choice([1, 1, R.randint(2, 6), R.randint(6, 60)]), R.choice([0, 0, 0, 0, 0, 2, 4])
    free = [R.randint(0, 1) if stuck else R.randint(2, 30), R.randint(1, 12), R.randint(1, 12)]
    v, el, clear = 0.1 if stuck else R.choice([0.0, 2.3, 5.2]), R.choice([0, 0, -6, -3, 4]), R.random() < 0.6
    line = head(f"foot, {wpn} in hand", free, v, R.choice([0, 0, 0, 30, -30]), stuck, b, d, v > 1)
    go = f"3{1 if free[1] > free[2] else 9}{turn(b)}50n" if stuck else f"{5 if abs(b) > 100 else 7 if abs(b) > 60 else 8 if abs(b) > 25 or d < 5 else 9}5{turn(b)}50n"
    if mode == "go":
        return (line + "arrived, stand", "55550n") if d < 3 else (line + "go there", go)
    if mode == "enter":
        return (line + "get in: door in reach", "55559e") if d < 2 else (line + "get in: door not in reach", go)
    if mode == "fists":
        return (line + "hit: in reach", f"55{turn(b)}58{'p' if abs(b) < 20 else 'k'}") if d < 2 else (line + "hit: not in reach", go)
    if mode == "grenade":
        return (line + "grenade: in range", "55559g") if clear and 5 < d < 15 and abs(b) < 10 else (line + "grenade: not in range", go)
    if wpn == "fists":
        return line + "shoot: no gun in hand", "55559s"
    if not clear or d > 20:
        return line + "shoot: no clear shot", go
    line += f"shoot: clear shot, target {side(b)}, el {el}"
    return (line, "55559f") if abs(b) < 3 and abs(el) < 3 else (line, f"55{turn(b)}{max(1, min(9, 5 + round(el / 3)))}0n")


def car(R):
    """One driving state line and the reference answer to it."""
    mode, stuck = R.choice(["go", "go", "go", "go", "exit"]), R.choice([0, 0, 0, 0, 3])
    b, d = R.choice([0, R.randint(-9, 9), R.randint(-40, 40), R.randint(-150, 150)]), R.choice([4, R.randint(8, 30), R.randint(30, 150)])
    v = 0.0 if stuck else R.choice([0.2, 4.0, 9.0, 14.0])
    free = [R.randint(0, 1) if stuck else R.randint(4, 30), R.randint(1, 9), R.randint(1, 9)]
    line = head("car", free, v, R.choice([0, 0, 20, -20]), stuck, b, d, v > 1)
    if mode == "exit":
        return (line + "get out: stopped", "59509x") if v < 0.8 else (line + "get out: still rolling", "59500n")
    if stuck:
        return line + "drive there", f"10{9 if b < 0 else 1}00n"
    if d < 8:
        return line + "arrived, stop", "59500n"
    return line + "drive there", f"{9 if abs(b) < 20 else 8 if abs(b) < 50 else 6}{4 if abs(b) > 60 and v > 10 else 0}{5 + max(-4, min(4, round(b / 12)))}00n"


def sane(got, want):
    g, w = got["raw"], want
    return g[5] == w[5] and (int(g[2]) - 5) * (int(w[2]) - 5) >= 0 and (g[2] == "5") == (w[2] == "5") and (int(g[0]) - 5) * (int(w[0]) - 5) >= 0 and (g[0] > "5") == (w[0] > "5")


def ask(line, driving):
    for wait in (1, 2, 4, 0):   # the key is shared with the live game: a 429 waits, it is not a wrong answer
        try:
            return driver.flash(FLASH, line, driving)[0] if FLASH else driver.jev(line, driving)
        except urllib.error.HTTPError as e:
            if e.code != 429 or not wait:
                raise
            time.sleep(wait)


def score(n=40):
    for name, make, driving in (("foot", foot, False), ("car", car, True)):
        R, ok, bad = random.Random(99), 0, []
        for _ in range(n):
            line, want = make(R)
            got = ask(line, driving)
            ok += sane(got, want)
            if not sane(got, want):
                bad.append(f"  {line.split(' | ', 5)[5]}: reference {want}, got {got['raw']}")
        print(f"{name}: {ok}/{n} sane")
        print("\n".join(bad[:12]))


def rate(seconds=8):
    R = random.Random(7)
    lines = [foot(R)[0] for _ in range(50)]
    driver.jev(lines[0], False)
    for lanes in (1, 3):
        lat, end = [], time.monotonic() + seconds

        def lane(k):
            while time.monotonic() < end:
                t0 = time.monotonic()
                driver.jev(lines[(k + len(lat)) % 50], False)
                lat.append(time.monotonic() - t0)
        th = [threading.Thread(target=lane, args=(k,)) for k in range(lanes)]
        [t.start() for t in th]
        [t.join() for t in th]
        lat.sort()
        print(f"{lanes} in flight: {len(lat) / seconds:.1f} answers/s, median {lat[len(lat) // 2] * 1000:.0f} ms, p90 {lat[int(len(lat) * .9)] * 1000:.0f} ms")


if __name__ == "__main__":
    if sys.argv[1:] == ["shots"]:
        for make, n in ((foot, 26), (car, 14)):
            R = random.Random(5)
            print("\n".join(" > ".join(make(R)) for _ in range(n)), end="\n\n")
    else:
        {"score": score, "rate": rate}[sys.argv[1]]()
