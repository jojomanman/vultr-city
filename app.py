"""Vultr City backend: the only place the Vultr key exists, and the sockets of the one shared city (`/ws`, the world
itself is the node child server/world.mjs; `?solo=1` runs a private city in the viewer's browser).

Three calls from a browser in "the model plays" mode, each with the frame it just rendered plus the game state:
`api/plan` (L1 goal + L2 steps, a Vultr vision model, rare), `api/decide` (L3 intent + verdict, same model, about every
2 s) and `api/control` (the pad: the Jev decision model on the on-demand GPU while it is up (gpu.py), then the fastest
Vultr model, VULTR_CTL_HZ calls a second shared by the pages where the model plays, then Jev on the CPU box at
CITY_JEV_URL; same prompt, back to back). Every plan and intent is kept in SQLite (runs/city.db, 7 days) so the model's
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
import secrets
import sqlite3
import sys
import threading
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

import driver
import gpu

HERE = Path(__file__).resolve().parent
RUNS = HERE / "runs"
MODELS = {"deepseek-v4.1-flash-1017": "none", "qwen3.8-flash-next": "none", "mimo-v2.6-flash": "none",
          "glm-5.3-flash": "low", "minimax-m3.1-flash": "low"}
DEFAULT = FLASH = next(iter(MODELS))
PER_SESSION_HZ, PER_IP_HZ, CONTROL_HZ = 2, 4, 6
FLASH_LANES = 4   # 6 calls/s at ~0.6 s each (test/pipeline_bench.py: 8 in flight at 100 ms gave 9/s, no 429)
MAX_LINE, MAX_EGO = 400, 3000   # the controller's state line, the decider's text table   # the controller's state line
JEV_LANES, JEV_HZ = 2, 1.4   # the Jev CPU server (CITY_JEV_URL, llama-server on a Vultr CPU box): measured 0.4-0.8 s alone, 2.7 s with all 4 slots busy, about 1.4 answers a second either way
VULTR_CTL_HZ = 8   # controller calls a second to Vultr Serverless over ALL pages together: the key carries about 10/s and plans and decisions need the rest (George 27 Nov)
GPU_LANES, GPU_HZ = 8, 12   # the on-demand GPU (gpu.py): 8 llama-server slots; 12/s over all pages is a guess until it is measured on a real A16
jev = {"ready": False, "busy": 0, "down": 0.0}   # ready: every slot has the rules in its cache; busy: calls in flight; down: no calls before this time
SESSION_AI_S = 15 * 60
DAILY_CAP = int(os.environ.get("CITY_DAILY_CAP", "8000"))
MAX_FRAME_B64, MAX_STATE = 200_000, 6000
KEEP_DAYS = 7
MAX_PLAYERS, PER_IP_PLAYERS, PAD_HZ, MAX_QUEUE = 60, 50, 30, 200   # an event's Wi-Fi is one IP for the whole room, so the per-IP cap is near the total

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
sessions = {}       # id -> {"first", "last", "stamps", "calls"}
ips = {}            # ip -> recent call stamps
daily = {"day": "", "calls": 0}
upstream = asyncio.Semaphore(12)
players = {}        # id -> {"name", "ip", "stamps", "snap", "text", "fresh"}: everyone with an open socket to the shared city
world = {"proc": None}
gpus = {"busy": 0, "m": gpu.Gpu()}
crowd_log = []      # the last 20 bystander batches: size and the orders the model gave (GET /health shows the newest)
RUNS.mkdir(exist_ok=True)
db = sqlite3.connect(RUNS / "city.db", check_same_thread=False, isolation_level=None)
db.execute("""CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY, session TEXT, model TEXT, created REAL, game_t INT, cash INT,
  state TEXT, level TEXT, motive TEXT, goal TEXT, steps TEXT, intent TEXT, target TEXT, verdict TEXT, why TEXT, ttft_ms INT, total_ms INT)""")
db.execute("DELETE FROM plans WHERE created < ?", (time.time() - KEEP_DAYS * 86400,))
db.execute("CREATE TABLE IF NOT EXISTS daily (day TEXT PRIMARY KEY, calls INT)")   # the cap's count outlives a restart: a deploy does not hand out a fresh day
daily["day"] = time.strftime("%Y-%m-%d")
daily["calls"] = (db.execute("SELECT calls FROM daily WHERE day = ?", (daily["day"],)).fetchone() or [0])[0]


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
    db.execute("INSERT OR REPLACE INTO daily VALUES (?, ?)", (day, daily["calls"]))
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
    d, ttft, total, m = await _vultr(model, driver.decide, frame, state, _text(body, "goal", 120), steps, _text(body, "active", 60), _text(body, "ego", MAX_EGO))
    s["calls"] += 1
    _log(sid, m, state, "decide", intent=d["intent"], target=d["target"], verdict=d["verdict"], why=d["why"], ttft=ttft, total=total)
    return {"intent": d, "ttft_ms": ttft, "total_ms": total, "model": m}


@app.post("/api/control")
async def control(request: Request):
    """The five bars and the action for the next moment, from one state line (no image: six tokens out, ~0.6 s on flash).
    Rationed: the pages whose model is playing (a control call in the last 3 s) share VULTR_CTL_HZ flash calls a second
    evenly, never less than 1/s each; a call beyond the page's share goes to the Jev CPU server while it has a free slot,
    and beyond that gets no inputs (the page keeps the pad as it is and waits). `by` is the HUD label ('' = no inputs),
    `rate` the calls a second this page may send now, `lanes` how many of them the browser keeps in flight.
    The GPU, while gpu.py has one up, goes first and spares the key: its own GPU_HZ share, then the same chain as above."""
    body = await _json(request)
    try:
        sid, line, driving, n = str(body["session"])[:40], body["line"], body["driving"], int(body["frame_no"])
        if not isinstance(line, str) or not 0 < len(line) <= MAX_LINE or not isinstance(driving, bool):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "bad request")
    s = await _admit(request, sid, "control", CONTROL_HZ, per_ip=False)
    now, t0, by, inputs = time.time(), time.monotonic(), "", None
    s["played"] = now
    pages = sum(1 for v in sessions.values() if now - v.get("played", 0) < 3)
    share = max(1.0, VULTR_CTL_HZ / pages)
    jev_up = bool(driver.JEV_URL) and jev["ready"] and now >= jev["down"]
    s["tokens"] = min(max(1.0, share), s.get("tokens", 1.0) + (now - s.get("filled", now)) * share)
    s["filled"] = now
    on_gpu = gpus["m"].url()
    if on_gpu and gpus["busy"] < GPU_LANES:
        gpus["busy"] += 1
        try:
            inputs, by = await asyncio.to_thread(driver.jev, line, driving, 3, *on_gpu), "Jev GPU"
        except Exception as e:   # one failed call falls through; gpu.py replaces a server that stays down
            print(f"control: gpu jev failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
        finally:
            gpus["busy"] -= 1
    if inputs is None and s["tokens"] >= 1:
        s["tokens"] -= 1
        try:
            inputs, _, _, by = await _vultr(FLASH, driver.flash, line, driving)
        except HTTPException:   # the daily cap or Vultr itself: Jev if it is there
            if not jev_up:
                raise
    if inputs is None and jev_up and jev["busy"] < JEV_LANES:
        jev["busy"] += 1
        try:
            inputs, by = await asyncio.to_thread(driver.jev, line, driving), "Jev CPU"
        except Exception as e:
            jev["down"] = now + 30
            print(f"control: jev failed, off for 30 s: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
        finally:
            jev["busy"] -= 1
    lanes = {"Jev GPU": GPU_LANES, "Jev CPU": JEV_LANES}.get(by, FLASH_LANES)
    return {"inputs": inputs, "by": by, "lanes": lanes, "ms": round((time.monotonic() - t0) * 1000), "frame": n, "pages": pages,
            "rate": round(share + (JEV_HZ / pages if jev_up else 0) + (GPU_HZ / pages if on_gpu else 0), 1), "gpu": gpus["m"].status}


def _tell(msg):
    """One message to the world process; dropped while it is down (it comes back with everyone rejoined)."""
    proc = world["proc"]
    if proc and proc.returncode is None:
        proc.stdin.write((json.dumps(msg) + "\n").encode())


async def _crowd(batch):
    """The bystanders' minds, the player AI's model on the same key: one call for the batch world.mjs sent, the answer
    back as orders. Counted against the daily cap; a failure leaves everyone on their scripted day."""
    try:
        if batch["lines"] and _spend():
            async with upstream:
                orders, _, _ = await asyncio.to_thread(driver.crowd, FLASH, batch["lines"], batch.get("events") or [])
            crowd_log.append({"t": round(time.time()), "n": len(batch["lines"]), "orders": orders})
            del crowd_log[:-20]
            if orders:
                _tell({"t": "orders", "orders": orders})
    except Exception as e:
        print(f"crowd: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
    finally:
        world["crowd"] = None


async def _world():
    """Keeps the shared city (server/world.mjs) alive and hands its lines to every socket: a JSON line (roster, events)
    is queued for each, a snapshot (base64 of the bytes) replaces the one not yet sent. A crash loses the world's
    state, not the players: they are joined again into the new one."""
    while True:
        try:
            world["proc"] = proc = await asyncio.create_subprocess_exec(
                "node", str(HERE / "server" / "world.mjs"), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=2 ** 20)
            for pid, p in players.items():
                _tell({"t": "join", "id": pid, "name": p["name"]})
            async for line in proc.stdout:
                if line.startswith(b'{"t":"crowd"'):
                    if not world.get("crowd"):   # one batch in flight: a slow answer skips the next batch, it does not queue them
                        world["crowd"] = asyncio.create_task(_crowd(json.loads(line)))
                    continue
                text = line.startswith(b"{")
                snap = None if text else base64.b64decode(line)
                for p in players.values():   # each socket sends at its own pace: a slow phone skips snapshots, it does not hold up the rest
                    if text:
                        p["text"] = p["text"][-MAX_QUEUE:] + [line.decode()]
                    else:
                        p["snap"] = snap
                    p["fresh"].set()
            await proc.wait()
        except OSError as e:
            print(f"world: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
        await asyncio.sleep(2)


def _warm_jev():
    """Every llama-server slot reads the rules and examples once (about 110 s each on that CPU, cold, half on foot and half
    driving); only then are pages sent there. Own threads: the long timeout must not stay on a pooled connection."""
    def one(driving):
        try:
            driver.jev("warm up", driving, timeout=240)
            jev["ready"] = True
        except Exception as e:
            print(f"jev warm-up failed: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
    slots = [threading.Thread(target=one, args=(i % 2 == 0,), daemon=True) for i in range(JEV_LANES)]
    for t in slots:
        t.start()


async def _gpu():
    """Boots the GPU while anyone is in the city, sockets or model pages (gpu.py has the caps and the kill switch)."""
    while True:
        now = time.time()
        active = bool(players) or any(now - v.get("played", 0) < 60 for v in sessions.values())
        try:
            await asyncio.to_thread(gpus["m"].tick, active)
        except Exception as e:   # tick() catches the API's errors; this is a bug or a full disk, and the loop must survive it
            print(f"gpu: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr, flush=True)
        await asyncio.sleep(gpu.TICK_S)


@app.on_event("startup")
async def _start_world():
    world["task"] = asyncio.create_task(_world())
    world["gpu"] = asyncio.create_task(_gpu())
    if driver.JEV_URL:
        _warm_jev()


@app.websocket("/ws")
async def play(ws: WebSocket):
    """One player in the shared city: no login, opening the socket is joining. `?id=` from an earlier `you` message takes
    the same character back after a dropped connection (the world keeps it 30 s)."""
    ip, pid = _ip(ws), ws.query_params.get("id", "")
    if len(players) >= MAX_PLAYERS or sum(p["ip"] == ip for p in players.values()) >= PER_IP_PLAYERS:
        await ws.close(1013)
        return
    if not (len(pid) == 8 and all(c in "0123456789abcdef" for c in pid)) or pid in players:
        pid = secrets.token_hex(4)
    name = "".join(c for c in ws.query_params.get("name", "") if c.isalnum() or c in " _-")[:16] or f"guest-{pid[:3]}"
    await ws.accept()
    p = players[pid] = {"name": name, "ip": ip, "stamps": [], "snap": None, "text": [], "fresh": asyncio.Event()}
    _tell({"t": "join", "id": pid, "name": name})
    await ws.send_text(json.dumps({"t": "you", "id": pid, "name": name}))

    async def send():
        while True:
            await p["fresh"].wait()
            p["fresh"].clear()
            text, snap, p["text"], p["snap"] = p["text"], p["snap"], [], None
            for line in text:
                await ws.send_text(line)
            if snap:
                await ws.send_bytes(snap)

    sender = asyncio.create_task(send())
    try:
        while True:
            m = json.loads(await ws.receive_text())
            if isinstance(m, dict) and isinstance(m.get("pad"), dict) and _rate(p["stamps"], time.time(), PAD_HZ):
                _tell({"t": "pad", "id": pid, "name": name, "pad": m["pad"], "ai": bool(m.get("ai")), "n": m.get("n")})
    except (WebSocketDisconnect, ValueError, RuntimeError):
        pass
    finally:
        sender.cancel()
        del players[pid]   # no leave: the world drops a character 30 s after its last pad, so a reconnect inside that gets it back (a later pad walks it in again)


@app.get("/api/models")
def models():
    return {"models": list(MODELS), "default": DEFAULT}


@app.get("/health")
def health():
    return {"ok": True, "players": len(players), "sessions": len(sessions), "calls_today": daily["calls"], "daily_cap": DAILY_CAP,
            "crowd": crowd_log[-1] if crowd_log else None, "gpu": gpus["m"].view()}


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
