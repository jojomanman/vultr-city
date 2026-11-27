"""N real sockets in the shared city: python test/mp_test.py [players] [seconds] [ws url]. Starts its own app on :8627
unless a url is given. Each client sends its pad 20 times a second; prints snapshots per second per client, the most
players a snapshot held, bytes per snapshot, and whether a reconnect with the same id got its character back (binary
messages are snapshots, byte 5 = players in it; text is JSON: you, roster, ev). Exit 1 on a miss."""
import asyncio
import json
import os
import random
import subprocess
import sys
import time
from pathlib import Path

import websockets

HERE = Path(__file__).resolve().parent.parent
N, SECS = int(sys.argv[1]) if len(sys.argv) > 1 else 20, float(sys.argv[2]) if len(sys.argv) > 2 else 15
URL = sys.argv[3] if len(sys.argv) > 3 else "ws://127.0.0.1:8627/ws"


async def client(i, out):
    async with websockets.connect(URL, max_size=2 ** 22) as ws:
        me, got, size, most, seen, t0 = json.loads(await ws.recv()), 0, 0, 0, False, time.monotonic()

        async def pads():
            while True:
                await ws.send(json.dumps({"pad": {"mx": random.uniform(-1, 1), "mz": random.uniform(-1, 1), "run": random.random() < 0.5, "shoot": random.random() < 0.1}}))
                await asyncio.sleep(0.05)

        task = asyncio.create_task(pads())
        while time.monotonic() - t0 < SECS:
            m = await ws.recv()
            if isinstance(m, bytes):
                got, size, most = got + 1, size + len(m), max(most, m[5])
            elif m.startswith('{"t":"roster"'):
                seen = seen or any(r[1] == me["id"] for r in json.loads(m)["players"])
        task.cancel()
        out.append({"id": me["id"], "name": me["name"], "hz": got / SECS, "bytes": size / max(got, 1), "players": most, "seen": seen})


async def main():
    out = []
    await asyncio.gather(*(client(i, out) for i in range(N)))
    hz = sorted(c["hz"] for c in out)
    ok = len(out) == N and all(c["seen"] and c["players"] == N for c in out) and hz[0] > 15
    print({"clients": len(out), "snapshots_per_s": {"min": round(hz[0], 1), "median": round(hz[len(hz) // 2], 1)}, "bytes_per_snapshot": round(sum(c["bytes"] for c in out) / len(out)), "most_players_in_a_snapshot": sorted({c["players"] for c in out})})
    async with websockets.connect(URL + "?id=" + out[0]["id"]) as ws:   # the same id inside 30 s is the same character
        again, m = json.loads(await ws.recv()), b""
        while isinstance(m, bytes) or not m.startswith('{"t":"roster"'):
            m = await ws.recv()
        back = again["id"] == out[0]["id"] and any(r[1] == again["id"] and r[2] == out[0]["name"] for r in json.loads(m)["players"])
        print({"reconnect_same_id": back, "players_now": len(json.loads(m)["players"])})
    return ok and back


if __name__ == "__main__":
    app = None if len(sys.argv) > 3 else subprocess.Popen([sys.executable, str(HERE / "app.py")], env={**os.environ, "CITY_PORT": "8627", "VULTR_INFERENCE_KEY": os.environ.get("VULTR_INFERENCE_KEY", "test")})
    try:
        time.sleep(3)
        good = asyncio.run(main())
    finally:
        if app:
            app.terminate()
    sys.exit(0 if good else 1)
