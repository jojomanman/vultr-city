"""Vultr City backend: the only place the Vultr key exists; the city itself runs in each viewer's browser.

Three calls from a browser in "the model plays" mode, each with the frame it just rendered plus the game state:
`api/plan` (L1 goal + L2 steps, a Vultr vision model, rare), `api/decide` (L3 intent + verdict, same model, about every
2 s) and `api/control` (the pad: a Jev decision model on CITY_JEV_URL replies with raw inputs, else the fastest Vultr model
with the same prompt; back to back). Every plan and intent is kept in SQLite (runs/city.db, 7 days) so the model's
behaviour can be studied afterwards.
The page is public while the key is not, so spend is bounded here: 2 plan/decide calls/s per session, 4/s per IP,
6 control calls/s per session, 15 minutes of AI per session and a daily cap that counts Vultr calls only (Jev is ours);
past any of them the browser falls back to a labelled script.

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
DEFAULT = FLASH = next(iter(MODELS))
PER_SESSION_HZ, PER_IP_HZ, CONTROL_HZ = 2, 4, 6
JEV_LANES = 3   # the test llama-server runs 3 slots (-np 3): three control calls in flight, staggered, triple the input rate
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
db.execute("""CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY, session TEXT, model TEXT, created REAL, game_t INT, cash INT,
  state TEXT, level TEXT, motive TEXT, goal TEXT, steps TEXT, intent TEXT, target TEXT, verdict TEXT, why TEXT, ttft_ms INT, total_ms INT)""")
db.execute("DELETE FROM plans WHERE created < ?", (time.time() - KEEP_DAYS * 86400,))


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
    return sessions.setdefault(sid, {"first": now, "last": now, "stamps": [], "control": [], "calls": 0})


async def _json(request):
    try:
        body = json.loads(await request.body())
        if not isinstance(body, dict):
            raise ValueError
        return body
    except ValueError:
        raise HTTPException(400, "bad request")


def _read(body, extra=()):
    """The request's session id, frame and state, or 400."""
    try:
        sid, frame, state = str(body["session"])[:40], body["frame"], body["state"]
        if not isinstance(frame, str) or len(frame) > MAX_FRAME_B64 or not isinstance(state, dict):
            raise ValueError
        base64.b64decode(frame, validate=True)
        if len(json.dumps(state)) > MAX_STATE or any(k not in body for k in extra):
            raise ValueError
    except (ValueError, KeyError, TypeError, binascii.Error):
        raise HTTPException(400, "bad request")
    return sid, frame, state


async def _admit(request, sid, stamps, hz, per_ip=True):
    """Session and IP rate limits and the 15 minute session budget; returns the session."""
    now = time.time()
    s = _session(sid, now)
    if now - s["first"] > SESSION_AI_S:
        raise HTTPException(429, "15 minute AI limit, reload to play again")
    if not _rate(s[stamps], now, hz) or (per_ip and not _rate(ips.setdefault(_ip(request), []), now, PER_IP_HZ)):
        raise HTTPException(429, "slow down")
    s["last"] = now
    return s


async def _vultr(model, fn, *args):
    """A Vultr call, counted against the daily cap, retried once on the next-fastest model: a transient upstream
    error should not leave the player standing. Returns (result, ttft, total, model used)."""
    if not _spend():
        raise HTTPException(429, "daily AI budget used up, back tomorrow")
    async with upstream:
        for m in [model] + [x for x in MODELS if x != model][:1]:
            try:
                return (*await asyncio.to_thread(fn, m, *args, MODELS[m]), m)
            except Exception as e:
                print(f"{fn.__name__}: {m} failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
    raise HTTPException(502, "model call failed")


def _log(sid, m, state, level, **f):
    t, cash = state.get("t"), state.get("cash")
    db.execute("INSERT INTO plans (session, model, created, game_t, cash, state, level, motive, goal, steps, intent, target, verdict, why, ttft_ms, total_ms)"
               " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (sid, m, time.time(), int(t) if isinstance(t, (int, float)) else 0, int(cash) if isinstance(cash, (int, float)) else 0, str(state.get("state"))[:20], level,
                f.get("motive"), f.get("goal"), json.dumps(f["steps"]) if "steps" in f else None, f.get("intent"), f.get("target"), f.get("verdict"), f.get("why"), f["ttft"], f["total"]))


def _text(body, key, n):
    return str(body.get(key) or "")[:n]


@app.post("/api/plan")
async def plan(request: Request):
    body = await _json(request)
    sid, frame, state = _read(body)
    model = body.get("model") if body.get("model") in MODELS else DEFAULT
    s = await _admit(request, sid, "stamps", PER_SESSION_HZ)
    p, ttft, total, m = await _vultr(model, driver.plan, frame, state, _text(body, "why", 120), _text(body, "failed", 160) or None)
    s["calls"] += 1
    _log(sid, m, state, "plan", motive=p["motive"], goal=p["goal"], steps=p["steps"], why=_text(body, "why", 120), ttft=ttft, total=total)
    return {"plan": p, "ttft_ms": ttft, "total_ms": total, "model": m}


@app.post("/api/decide")
async def decide(request: Request):
    body = await _json(request)
    sid, frame, state = _read(body, ("goal", "steps", "active"))
    model = body.get("model") if body.get("model") in MODELS else DEFAULT
    s = await _admit(request, sid, "stamps", PER_SESSION_HZ)
    steps = [str(x)[:60] for x in body["steps"]][:5] if isinstance(body["steps"], list) else []
    d, ttft, total, m = await _vultr(model, driver.decide, frame, state, _text(body, "goal", 120), steps, _text(body, "active", 60))
    s["calls"] += 1
    _log(sid, m, state, "decide", intent=d["intent"], target=d["target"], verdict=d["verdict"], why=d["why"], ttft=ttft, total=total)
    return {"intent": d, "ttft_ms": ttft, "total_ms": total, "model": m}


@app.post("/api/control")
async def control(request: Request):
    """The raw inputs for the next moment: Jev when CITY_JEV_URL answers, else the flash model; `by` is the HUD label,
    `lanes` how many of these calls the browser may keep in flight (Jev's llama-server slots; one for a paid model)."""
    body = await _json(request)
    sid, frame, state = _read(body, ("frame_no",))
    if "driving" not in state:
        raise HTTPException(400, "bad request")
    await _admit(request, sid, "control", CONTROL_HZ, per_ip=False)
    plan, t0, by = {k: _text(body, k, 120) for k in ("goal", "step", "intent")}, time.monotonic(), None
    if driver.JEV_URL:
        try:
            inputs = await asyncio.to_thread(driver.jev, frame, state, plan)
            by = "Jev on PC (test)"
        except Exception as e:
            print(f"control: jev failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
    if by is None:
        inputs, _, _, m = await _vultr(FLASH, driver.flash, frame, state, plan)
        by = f"{m} (Jev offline)"
    return {"inputs": inputs, "by": by, "lanes": JEV_LANES if by.startswith("Jev") else 1, "ms": round((time.monotonic() - t0) * 1000), "frame": body["frame_no"]}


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
