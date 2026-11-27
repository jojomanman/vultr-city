"""Vultr City backend: the only place the Vultr key exists; the city itself runs in each viewer's browser.

About every 1.5 s a browser in "the model plays" mode sends the frame it just rendered plus the game
state; this process calls the vision model and returns its decision (goal + one action). Every decision
is kept in SQLite (runs/city.db, 7 days) so the model's behaviour can be studied afterwards.
The page is public while the key is not, so spend is bounded here: 2 decisions/s per session, 4/s per
IP, 15 minutes of AI per session and a daily call cap; past any of them the browser falls back to a
labelled script.

Models: the Vultr vision models that answered every call of the Vultr Drift bench
(projects/vultr-drift/bench/results.json), fastest first, each at the reasoning effort it was measured at.
Paths are relative so the app works behind Tailscale Funnel's /city prefix (Funnel strips it) and at /
on a Vultr VM alike.
"""
import asyncio
import base64
import binascii
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

import driver

HERE = Path(__file__).resolve().parent
RUNS = HERE / "runs"
MODELS = {"deepseek-v4.1-flash-1017": "none", "qwen3.8-flash-next": "none", "mimo-v2.6-flash": "none",
          "glm-5.3-flash": "low", "minimax-m3.1-flash": "low"}
DEFAULT = next(iter(MODELS))
PER_SESSION_HZ, PER_IP_HZ = 2, 4
SESSION_AI_S = 15 * 60
DAILY_CAP = int(os.environ.get("CITY_DAILY_CAP", "8000"))
MAX_FRAME_B64, MAX_STATE = 200_000, 6000
KEEP_DAYS = 7

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
sessions = {}       # id -> {"first", "last", "stamps", "calls"}
ips = {}            # ip -> recent call stamps
daily = {"day": "", "calls": 0}
upstream = asyncio.Semaphore(12)
RUNS.mkdir(exist_ok=True)
db = sqlite3.connect(RUNS / "city.db", check_same_thread=False, isolation_level=None)
db.execute("""CREATE TABLE IF NOT EXISTS decisions (id INTEGER PRIMARY KEY, session TEXT, model TEXT, created REAL,
  game_t INT, cash INT, state TEXT, doing TEXT, goal TEXT, action TEXT, target TEXT, why TEXT, ttft_ms INT, total_ms INT)""")
db.execute("DELETE FROM decisions WHERE created < ?", (time.time() - KEEP_DAYS * 86400,))


def _ip(request):
    # Behind Funnel the peer is loopback and the proxy appends the real client last;
    # earlier entries are whatever the client sent. Direct on a VM, the peer is the client.
    peer = request.client.host if request.client else "?"
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[-1].strip() if peer in ("127.0.0.1", "::1") and fwd else peer


def _rate(stamps, now, hz):
    stamps[:] = [t for t in stamps if now - t < 1]
    if len(stamps) >= hz:
        return False
    stamps.append(now)
    return True


def _spend():
    """Counts one model call against the daily cap; False when it is used up."""
    day = time.strftime("%Y-%m-%d")
    if daily["day"] != day:
        daily.update(day=day, calls=0)
    if daily["calls"] >= DAILY_CAP:
        return False
    daily["calls"] += 1
    return True


def _session(sid, now):
    if len(sessions) > 500:
        for old in [s for s, v in sessions.items() if now - v["last"] > 3600]:
            del sessions[old]
        for ip in [i for i, v in ips.items() if not v or now - v[-1] > 60]:
            del ips[ip]
    return sessions.setdefault(sid, {"first": now, "last": now, "stamps": [], "calls": 0})


@app.post("/api/decide")
async def decide(request: Request):
    try:
        body = json.loads(await request.body())
        sid, frame, state = str(body["session"])[:40], body["frame"], body["state"]
        if not isinstance(frame, str) or len(frame) > MAX_FRAME_B64 or not isinstance(state, dict):
            raise ValueError
        base64.b64decode(frame, validate=True)
        if len(json.dumps(state)) > MAX_STATE:
            raise ValueError
    except (ValueError, KeyError, TypeError, binascii.Error):
        raise HTTPException(400, "bad request")
    model = body.get("model") if body.get("model") in MODELS else DEFAULT
    now = time.time()
    s = _session(sid, now)
    if now - s["first"] > SESSION_AI_S:
        raise HTTPException(429, "15 minute AI limit, reload to play again")
    if not _rate(s["stamps"], now, PER_SESSION_HZ) or not _rate(ips.setdefault(_ip(request), []), now, PER_IP_HZ):
        raise HTTPException(429, "slow down")
    if not _spend():
        raise HTTPException(429, "daily AI budget used up, back tomorrow")
    s["last"] = now
    # One retry on the next-fastest model: a transient upstream error should not leave the player standing.
    async with upstream:
        for m in [model] + [x for x in MODELS if x != model][:1]:
            try:
                d, ttft, total = await asyncio.to_thread(driver.call, m, frame, state, MODELS[m])
                break
            except Exception as e:
                print(f"decide: {m} failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
        else:
            raise HTTPException(502, "model call failed")
    s["calls"] += 1
    doing = state.get("doing") if isinstance(state.get("doing"), dict) else {}
    db.execute("INSERT INTO decisions (session, model, created, game_t, cash, state, doing, goal, action, target, why, ttft_ms, total_ms)"
               " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (sid, m, now, int(state.get("t") or 0) if isinstance(state.get("t"), (int, float)) else 0,
                int(state.get("cash") or 0) if isinstance(state.get("cash"), (int, float)) else 0, str(state.get("state"))[:20],
                json.dumps(doing)[:200], d["goal"], d["action"], d["target"], d["why"], ttft, total))
    return {"decision": d, "ttft_ms": ttft, "total_ms": total, "model": m}


@app.get("/api/models")
def models():
    return {"models": list(MODELS), "default": DEFAULT}


@app.get("/health")
def health():
    return {"ok": True, "sessions": len(sessions), "calls_today": daily["calls"], "daily_cap": DAILY_CAP}


@app.middleware("http")
async def revalidate(request, call_next):
    # The game is a handful of ES modules that change together; a stale one against a fresh one breaks the page.
    r = await call_next(request)
    r.headers.setdefault("Cache-Control", "no-cache")
    return r


app.mount("/", StaticFiles(directory=HERE / "static", html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.environ.get("CITY_HOST", "127.0.0.1"), port=int(os.environ.get("CITY_PORT", "8620")),
                log_level="warning", proxy_headers=False)
