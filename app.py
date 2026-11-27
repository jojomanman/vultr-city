"""Vultr City backend: the only place the Vultr key exists; the city runs in each viewer's browser.

Every viewer's browser runs its own city. About twice a second it sends the camera
views it just rendered plus the game state; this process calls the vision model and
returns its plan (mission pick, next turn, speed, drive/walk/enter/exit). The model
also writes the player's 60 Hz controller (api/controller) and rewrites it after
missions, crashes and failures. Runs, missions and controller versions live in
SQLite (runs/city.db); the best earlier controller seeds the next session.
The key stays server-side while the page is public, so spend is bounded here:
3 plans/s per session, 6/s per IP, one rewrite per 12 s, 15 minutes of AI per
session and a daily call cap. Results are reported by the browser and clamped for
plausibility; the board is a demo board, not a tamper-proof one.

Models: the Vultr vision models that answered every call of the Vultr Drift bench
(projects/vultr-drift/bench/results.json, real game frame), fastest first, each at
the reasoning effort it was measured at; the other effort mostly returns no content.
Paths are relative so the app works behind Tailscale Funnel's /city prefix (Funnel
strips it) and at / on a Vultr VM alike.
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
          "glm-5.3-flash": "low", "minimax-m3.1-flash": "low", "nemotron-3-nano-omni-30b-a3b-reasoning": "none"}
DEFAULT = next(iter(MODELS))
PER_SESSION_HZ, PER_IP_HZ = 3, 6
SESSION_AI_S = 15 * 60
REWRITE_GAP_S, REWRITE_GAP_ERROR_S, MAX_REWRITES = 12, 4, 25
CODE_EFFORT = "medium"
DAILY_CAP = int(os.environ.get("CITY_DAILY_CAP", "20000"))
MAX_FRAME_B64 = 200_000
MISSION_TYPES = ("drive", "park", "deliver", "chase")
# A mission takes at least ~10 s of driving, so a session cannot have finished more than one per 5 plans.
CALLS_PER_MISSION = 5

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
sessions = {}       # id -> {"first", "last", "stamps", "calls", "model", "rewrites", "last_rewrite", "missions"}
ips = {}            # ip -> recent call stamps
daily = {"day": "", "calls": 0}
upstream = asyncio.Semaphore(12)
RUNS.mkdir(exist_ok=True)
db = sqlite3.connect(RUNS / "city.db", check_same_thread=False, isolation_level=None)
db.row_factory = sqlite3.Row
db.executescript("""
CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, model TEXT, views INT, started REAL, updated REAL,
  done INT DEFAULT 0, failed INT DEFAULT 0, cash INT DEFAULT 0, crashes INT DEFAULT 0, peds INT DEFAULT 0,
  distance INT DEFAULT 0, seconds REAL DEFAULT 0, latency_ms INT, versions INT DEFAULT 0);
CREATE TABLE IF NOT EXISTS missions (id INTEGER PRIMARY KEY, session TEXT, model TEXT, type TEXT, given_by TEXT,
  ok INT, seconds REAL, crashes INT, peds INT, plan TEXT, created REAL);
CREATE TABLE IF NOT EXISTS controllers (id INTEGER PRIMARY KEY, session TEXT, version INT, model TEXT, code TEXT,
  lesson TEXT, reason TEXT, based_on INT, created REAL, write_ms INT, seconds REAL DEFAULT 0, distance INT DEFAULT 0,
  done INT DEFAULT 0, failed INT DEFAULT 0, crashes INT DEFAULT 0, peds INT DEFAULT 0, UNIQUE(session, version));
""")
STAT_KEYS = ("seconds", "distance", "done", "failed", "crashes", "peds")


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


def _prune(now):
    for sid in [s for s, v in sessions.items() if now - v["last"] > 3600]:
        del sessions[sid]
    for ip in [i for i, v in ips.items() if not v or now - v[-1] > 60]:
        del ips[ip]


def _spend():
    """Counts one model call against the daily cap; returns a 429 response when it is used up."""
    day = time.strftime("%Y-%m-%d")
    if daily["day"] != day:
        daily.update(day=day, calls=0)
    if daily["calls"] >= DAILY_CAP:
        return JSONResponse({"detail": "daily AI budget used up, back tomorrow"}, 429, {"x-stop": "Daily AI budget used up"})
    daily["calls"] += 1
    return None


def _session(sid, model, now):
    if len(sessions) > 500:
        _prune(now)
    return sessions.setdefault(sid, {"first": now, "last": now, "stamps": [], "calls": 0, "model": model,
                                     "rewrites": 0, "last_rewrite": 0, "missions": 0})


async def _json(request):
    try:
        b = json.loads(await request.body())
        if not isinstance(b, dict):
            raise ValueError
        return b
    except ValueError:
        raise HTTPException(400, "bad request")


@app.post("/api/plan")
async def plan(request: Request):
    body = await _json(request)
    try:
        sid, frame, state = str(body["session"])[:40], body["frame"], body["state"]
        if not isinstance(frame, str) or len(frame) > MAX_FRAME_B64 or not isinstance(state, dict):
            raise ValueError
        base64.b64decode(frame, validate=True)
        if len(json.dumps(state)) > 1500:
            raise ValueError
    except (ValueError, KeyError, TypeError, binascii.Error):
        raise HTTPException(400, "bad request")
    model = body.get("model") if body.get("model") in MODELS else DEFAULT
    now = time.time()
    s = _session(sid, model, now)
    if now - s["first"] > SESSION_AI_S:
        return JSONResponse({"detail": "session limit reached"}, 429, {"x-stop": "15 minute AI limit, reload to play again"})
    if not _rate(s["stamps"], now, PER_SESSION_HZ) or not _rate(ips.setdefault(_ip(request), []), now, PER_IP_HZ):
        raise HTTPException(429, "slow down")
    if stop := _spend():
        return stop
    s.update(last=now, model=model)
    # One retry on the next-fastest model: a transient upstream error should not leave the player without a plan.
    tries = [model] + [m for m in MODELS if m != model][:1]
    async with upstream:
        for m in tries:
            try:
                p, ttft, total = await asyncio.to_thread(driver.call, m, frame, state, MODELS[m])
                break
            except Exception as e:
                print(f"plan: {m} failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
        else:
            raise HTTPException(502, "model call failed")
    s["calls"] += 1
    return {"plan": p, "ttft_ms": ttft, "total_ms": total, "model": m}


def _stats_line(r):
    return (f"v{r['version']}: {r['seconds']:.0f} s, {r['distance']} m, missions done {r['done']}, failed {r['failed']}, "
            f"crashes {r['crashes']}, pedestrians hit {r['peds']}")


def _brief(sid, version, reason, error, events, snapshot):
    rows = db.execute("SELECT * FROM controllers WHERE session=? ORDER BY version", (sid,)).fetchall()
    parts = [f"Reason for this rewrite: {reason}." + (f" Error: {error}" if error else "")]
    best = None
    if rows:
        cur = rows[-1]
        parts.append("Versions so far this session:\n" + "\n".join(_stats_line(r) for r in rows))
        if events:
            parts.append("Recent events of v%d:\n- " % cur["version"] + "\n- ".join(events))
        parts.append(f"Right now (sensors, the vision plan, your controller's output): {snapshot}")
        parts.append(f"Current code (v{cur['version']}):\n```js\n{cur['code']}\n```\n"
                     f"Write v{cur['version'] + 1}: keep what works, fix what the stats and events show.")
    else:
        best = db.execute("SELECT * FROM controllers WHERE seconds >= 60 AND done > 0 "
                          "ORDER BY (done * 3.0 - crashes - peds * 2.0) * 60.0 / seconds DESC LIMIT 1").fetchone()
        lessons = [r["lesson"] for r in db.execute(
            "SELECT lesson FROM controllers WHERE lesson != '' ORDER BY id DESC LIMIT 6")]
        if best:
            parts.append(f"Best controller from earlier sessions ({_stats_line(best)}):\n```js\n{best['code']}\n```")
        if lessons:
            parts.append("Lessons from earlier versions:\n- " + "\n- ".join(lessons))
        parts.append("Write v1 for this session" + (", improving on the best earlier controller." if best else "."))
    return "\n\n".join(parts), (best["id"] if best else None)


@app.post("/api/controller")
async def controller(request: Request):
    body = await _json(request)
    try:
        sid, version = str(body["session"])[:40], int(body.get("version") or 0)
        reason = str(body.get("reason", "start"))[:20]
        error = str(body.get("error") or "")[:200]
        events = [str(e)[:160] for e in (body.get("events") or [])][:8]
        snapshot = json.dumps(body.get("snapshot") or {}, separators=(",", ":"))[:900]
        st = body.get("stats") or {}
        stats = {k: max(0, float(st.get(k) or 0)) for k in STAT_KEYS}
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(400, "bad request")
    now = time.time()
    s = _session(sid, body.get("model") if body.get("model") in MODELS else DEFAULT, now)
    gap = REWRITE_GAP_ERROR_S if reason == "error" else REWRITE_GAP_S
    if s["rewrites"] >= MAX_REWRITES or now - s["last_rewrite"] < gap:
        raise HTTPException(429, "rewrite rate limit")
    if stop := _spend():
        return stop
    s.update(last_rewrite=now, last=now)
    s["rewrites"] += 1
    if version:
        stats["done"] = min(stats["done"], s["missions"])
        db.execute("UPDATE controllers SET seconds=?, distance=?, done=?, failed=?, crashes=?, peds=? WHERE session=? AND version=?",
                   (*(stats[k] for k in STAT_KEYS), sid, version))
    brief, based_on = _brief(sid, version, reason, error, events, snapshot)
    model = s["model"]
    # Rewrites are async (the player keeps going on the old version), so they get thinking time, as in
    # Vultr Drift where "medium" halved the crashes of "none". v1 uses the fast effort: the player waits for it.
    efforts = (MODELS[model],) if not version else (CODE_EFFORT, MODELS[model])
    err = None
    for effort in dict.fromkeys(efforts):
        try:
            code, lesson, ms = await asyncio.to_thread(driver.write_controller, model, brief, effort, 90)
            break
        except Exception as e:
            print(f"controller: {model} effort={effort} failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
            err = e
    else:
        raise HTTPException(502, f"rewrite failed: {str(err)[:80]}")
    new = (db.execute("SELECT MAX(version) FROM controllers WHERE session=?", (sid,)).fetchone()[0] or 0) + 1
    db.execute("INSERT INTO controllers (session, version, model, code, lesson, reason, based_on, created, write_ms) "
               "VALUES (?,?,?,?,?,?,?,?,?)", (sid, new, model, code, lesson, reason, based_on, now, ms))
    return {"version": new, "code": code, "lesson": lesson, "write_ms": ms, "model": model, "based_on": based_on}


@app.post("/api/mission")
async def mission(request: Request):
    b = await _json(request)
    try:
        sid, kind, ok = str(b["session"])[:40], str(b["type"]), bool(b["ok"])
        given = "viewer" if b.get("given_by") == "viewer" else "model"
        seconds, crashes, peds = max(0.0, float(b.get("seconds") or 0)), max(0, int(b.get("crashes") or 0)), max(0, int(b.get("peds") or 0))
        if kind not in MISSION_TYPES:
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise HTTPException(400, "bad request")
    s = sessions.get(sid)
    if not s or (ok and (s["missions"] + 1) * CALLS_PER_MISSION > s["calls"]):
        raise HTTPException(404, "unknown session or implausible result")
    s["missions"] += ok
    db.execute("INSERT INTO missions (session, model, type, given_by, ok, seconds, crashes, peds, plan, created) VALUES (?,?,?,?,?,?,?,?,?,?)",
               (sid, s["model"], kind, given, int(ok), seconds, crashes, peds, str(b.get("plan") or "")[:140], time.time()))
    return {"ok": True}


@app.post("/api/score")
async def score(request: Request):
    b = await _json(request)   # sendBeacon posts text/plain, so the body is parsed by hand
    try:
        sid = str(b["session"])[:40]
        vals = {k: max(0, int(b.get(k) or 0)) for k in ("done", "failed", "cash", "crashes", "peds", "distance", "latency_ms", "versions")}
        views, seconds = int(b.get("views") or 1), max(0.0, float(b.get("seconds") or 0))
    except (ValueError, KeyError, TypeError):
        raise HTTPException(400, "bad request")
    s = sessions.get(sid)
    if not s or not s["calls"]:
        raise HTTPException(404, "unknown session")
    vals["done"] = min(vals["done"], s["missions"])
    db.execute("""INSERT INTO runs (session, model, views, started, updated, done, failed, cash, crashes, peds, distance, seconds, latency_ms, versions)
                  VALUES (:session,:model,:views,:started,:now,:done,:failed,:cash,:crashes,:peds,:distance,:seconds,:latency_ms,:versions)
                  ON CONFLICT(session) DO UPDATE SET updated=:now, done=:done, failed=:failed, cash=:cash, crashes=:crashes, peds=:peds,
                  distance=:distance, seconds=:seconds, latency_ms=:latency_ms, versions=:versions""",
               {**vals, "session": sid, "model": s["model"], "views": views if views in (1, 2, 4) else 1,
                "started": s["first"], "now": time.time(), "seconds": seconds})
    return {"ok": True}


@app.get("/api/board")
def get_board():
    now = time.time()
    models = [dict(r) for r in db.execute(
        "SELECT r.model, COUNT(*) AS runs, SUM(r.done) AS done, SUM(r.done + r.failed) AS tried, "
        "ROUND(SUM(r.crashes) * 60.0 / MAX(SUM(r.seconds), 1), 1) AS crashes_per_min, CAST(AVG(r.latency_ms) AS INT) AS latency_ms, "
        "(SELECT CAST(AVG(m.seconds) AS INT) FROM missions m WHERE m.model = r.model AND m.ok) AS mission_s "
        "FROM runs r WHERE r.seconds >= 30 GROUP BY r.model ORDER BY done DESC, crashes_per_min LIMIT 4")]
    types = [dict(r) for r in db.execute(
        "SELECT type, COUNT(*) AS tried, SUM(ok) AS done, CAST(AVG(CASE WHEN ok THEN seconds END) AS INT) AS mission_s "
        "FROM missions GROUP BY type ORDER BY type")]
    ctrls = [dict(r) for r in db.execute(
        "SELECT id, version, model, lesson, done, crashes + peds AS crashes, CAST(distance * 60.0 / seconds AS INT) AS m_per_min "
        "FROM controllers WHERE seconds >= 30 ORDER BY done * 60.0 / seconds DESC, crashes * 60.0 / seconds LIMIT 4")]
    return {"models": models, "types": types, "controllers": ctrls,
            "live": sum(1 for v in sessions.values() if now - v["last"] < 5),
            "choices": list(MODELS), "default": DEFAULT, "calls_today": daily["calls"], "daily_cap": DAILY_CAP}


@app.get("/health")
def health():
    return {"ok": True, "default": DEFAULT}


app.mount("/", StaticFiles(directory=HERE / "static", html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.environ.get("CITY_HOST", "127.0.0.1"), port=int(os.environ.get("CITY_PORT", "8610")),
                proxy_headers=False)
