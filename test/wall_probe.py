"""Does the controller model see the walls? (Jonas 19:31 "it clearly doesnt see walls then, Just implement its vision
better"). Puts the player near buildings, trees, lamp posts and fences (test/wall_cases.mjs), shows the model the same
system prompt and state line the controller gets, and asks where the nearest solid thing is. Scored against the sim's
own rays: direction exact, or one 45 deg step off; distance within 0.5 m.
    python3 test/wall_probe.py [n] [model]"""
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import driver  # noqa: E402

DIRS = ["ahead", "ahead-right", "right", "behind-right", "behind", "behind-left", "left", "ahead-left"]
QUESTION = "\nQuestion, not a control answer this time: where is the nearest solid thing to you? Reply only: <one of " + ", ".join(DIRS) + "> <metres>"


def main(n=16, model="deepseek-v4.1-flash-1017"):
    here = Path(__file__).resolve().parent
    cases = [json.loads(x) for x in subprocess.run(["node", str(here / "wall_cases.mjs"), str(n)], capture_output=True, text=True, check=True).stdout.splitlines()]
    exact = near = metres = 0
    for c in cases:
        try:
            text, _, _ = driver._chat(model, driver.CONTROL_SYSTEM[False], None, c["line"] + QUESTION, "none", 12, 15, stream=False)
        except Exception as e:  # a 429 or timeout is a lost case, not a wrong one
            print(f"ERR  {c['dir']} {c['m']} | {type(e).__name__}: {e}")
            continue
        words = text.strip().lower().split()
        said = next((d for d in sorted(DIRS, key=len, reverse=True) if d in text.lower()), None)
        num = next((float(w) for w in words if w.replace(".", "", 1).isdigit()), None)
        step = min((DIRS.index(said) - DIRS.index(c["dir"])) % 8, (DIRS.index(c["dir"]) - DIRS.index(said)) % 8) if said else 9
        exact += step == 0
        near += step <= 1
        metres += num is not None and abs(num - c["m"]) <= 0.5
        print(f"{'ok  ' if step == 0 else 'near' if step == 1 else 'MISS'} truth {c['dir']} {c['m']} | said {text.strip()!r} | {c['line'][:90]}")
    print(f"{len(cases)} cases: direction exact {exact}, within 45 deg {near}, metres within 0.5 {metres}")


if __name__ == "__main__":
    main(*(int(a) if i == 0 else a for i, a in enumerate(sys.argv[1:])))
