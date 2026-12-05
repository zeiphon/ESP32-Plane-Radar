#!/usr/bin/env python3
"""
Local preview of the web UI with a simulated radar (no ESP32 needed).

    python3 scripts/web_dev_server.py [--port 8080] [--bundled] [--setup-mode]

Serves web/ as-is (edit + reload) and mocks the device API from
src/services/web_api.cpp: settings, simulated aircraft, real runways parsed
from src/data/large_airports_data.cpp, and road map upload/download.
--bundled serves the single inlined page exactly as the firmware embeds it.
"""

import argparse
import email.parser
import email.policy
import gzip
import json
import math
import mimetypes
import os
import random
import re
import struct
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
KM_PER_DEG = 111.0
RANGES = [5, 10, 15, 25]


def load_airports():
    path = os.path.join(ROOT, "src", "data", "large_airports_data.cpp")
    text = open(path, encoding="utf-8").read()
    airports = [(m[0], int(m[1]) / 1e7, int(m[2]) / 1e7)
                for m in re.findall(r'\{"(\w{4})", (-?\d+), (-?\d+)\}', text)]
    runways = [tuple(int(v) for v in m)
               for m in re.findall(r"\{(\d+), (-?\d+), (-?\d+), (-?\d+), (-?\d+), \d+\}", text)]
    return airports, runways


AIRPORTS, RUNWAYS = load_airports()


class Device:
    def __init__(self, setup_mode):
        self.setup_mode = setup_mode
        self.started = time.time()
        self.settings = {
            "lat": 52.3676, "lon": 4.9041, "miles": False, "runways": True,
            "range": 1, "rotation": 0,
            "roads": {"enabled": True, "color": "#6e82aa", "brightness": 60,
                      "width": 1, "emphasize": True},
        }
        self.roads = None  # bytes
        self.planes = []
        self.last_fetch = time.time()
        self.spawn_planes()

    # ---- simulated traffic
    def spawn_planes(self):
        rnd = random.Random(7)
        self.planes = []
        for i in range(14):
            dist = rnd.uniform(1, 30)
            brg = rnd.uniform(0, 360)
            self.planes.append({
                "e": dist * math.sin(math.radians(brg)),
                "n": dist * math.cos(math.radians(brg)),
                "trk": rnd.uniform(0, 360), "gs": rnd.uniform(120, 460),
                "cs": rnd.choice(["KLM", "TRA", "EZY", "DLH", "BAW", "RYR"]) + str(rnd.randint(100, 1999)),
                "t": rnd.choice(["B738", "A320", "E190", "B77W", "A21N", "DH8D"]),
                "alt": rnd.randint(15, 380) * 100,
            })

    def aircraft(self):
        now = time.time()
        dt = now - self.last_fetch
        self.last_fetch = now
        lat0, lon0 = self.settings["lat"], self.settings["lon"]
        cos = math.cos(math.radians(lat0))
        out = []
        for p in self.planes:
            km = p["gs"] * 1.852 * dt / 3600
            p["e"] += km * math.sin(math.radians(p["trk"]))
            p["n"] += km * math.cos(math.radians(p["trk"]))
            if math.hypot(p["e"], p["n"]) > 40:  # wrap around
                p["e"], p["n"] = -p["e"] * 0.9, -p["n"] * 0.9
            lat = lat0 + p["n"] / KM_PER_DEG
            lon = lon0 + p["e"] / (KM_PER_DEG * cos)
            out.append([round(lat, 5), round(lon, 5), p["trk"], p["trk"] + 3, p["gs"], 800,
                        p["cs"], p["t"], f"{p['alt']} ft"])
        return {"age_ms": 400, "ac": out}

    def runways(self):
        lat0, lon0 = self.settings["lat"], self.settings["lon"]
        cos = math.cos(math.radians(lat0))
        index = {}
        airports = []
        for i, (ident, lat, lon) in enumerate(AIRPORTS):
            d = math.hypot((lon - lon0) * KM_PER_DEG * cos, (lat - lat0) * KM_PER_DEG)
            if d <= 45:
                index[i] = len(airports)
                airports.append({"id": ident, "lat": lat, "lon": lon})
        rws = [[r[1] / 1e7, r[2] / 1e7, r[3] / 1e7, r[4] / 1e7, index[r[0]]]
               for r in RUNWAYS if r[0] in index]
        return {"airports": airports, "runways": rws}

    # ---- roads
    def roads_info(self):
        if not self.roads:
            return {"present": False}
        b = self.roads
        _, _, count, unit, lat, lon, created, detail = struct.unpack_from("<4sBBHiiIB", b, 0)
        levels = []
        for i in range(count):
            radius, off, length, lines, max_class = struct.unpack_from("<IIIHB", b, 32 + i * 16)
            levels.append({"radius_m": radius, "bytes": length, "lines": lines, "max_class": max_class})
        return {"present": True, "bytes": len(b), "lat": lat / 1e7, "lon": lon / 1e7,
                "created": created, "detail": detail, "levels": levels}

    def state(self):
        label = (lambda km: f"{round(km / 1.609344)}mi") if self.settings["miles"] else (lambda km: f"{km}km")
        return {
            "version": "dev-mock",
            "mode": "setup" if self.setup_mode else "lan",
            "settings": self.settings,
            "ranges": [{"label": label(k), "ring_km": k, "outer_km": k * 4 / 3} for k in RANGES],
            "screen": {"size": 240, "outer_radius": 107, "rings": 4},
            "roads": self.roads_info(),
            "status": {
                "ip": "192.168.1.42", "ssid": "HomeNetwork", "rssi": -61,
                "uptime_s": int(time.time() - self.started), "heap_free": 112340,
                "heap_min": 71230, "heap_max_block": 65524, "chip": "ESP32-C3",
                "flash_size": 4194304, "sketch_size": 1360000, "sketch_space": 3145728,
                "fs_total": 917504 if self.roads else 0,
                "fs_used": (len(self.roads) + 8192) if self.roads else 0,
                "aircraft": len(self.planes), "adsb_age_ms": 1800, "adsb_ok": 321,
                "adsb_failed": 2, "adsb_last_error": -11,
            },
        }


def merge(dst, src):
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            merge(dst[k], v)
        else:
            dst[k] = v


def bundled_page():
    sys.path.insert(0, os.path.join(ROOT, "scripts"))
    import importlib.util
    spec = importlib.util.spec_from_file_location("gen", os.path.join(ROOT, "scripts", "generate_sources.py"))
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)  # also regenerates src/generated (harmless)
    return gzip.compress(gen.bundle_html().encode("utf-8"))


class Handler(BaseHTTPRequestHandler):
    device = None
    bundled = None
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if os.environ.get("QUIET"):
            return
        super().log_message(fmt, *args)

    def send_body(self, code, body, ctype, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def json(self, obj, code=200):
        self.send_body(code, json.dumps(obj).encode(), "application/json")

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def do_GET(self):
        path = urlparse(self.path).path
        d = self.device
        if path == "/api/state":
            return self.json(d.state())
        if path == "/api/aircraft":
            return self.json(d.aircraft() if not d.setup_mode else {"age_ms": 0, "ac": []})
        if path == "/api/runways":
            return self.json(d.runways())
        if path == "/api/roads":
            if not d.roads:
                return self.json({"error": "no road map stored"}, 404)
            return self.send_body(200, d.roads, "application/octet-stream")
        if path == "/wifi":
            return self.send_body(200, b"<h1>WiFiManager page (mock)</h1><a href='/'>Back</a>", "text/html")
        if path in ("/", "/app") and self.bundled:
            return self.send_body(200, self.bundled, "text/html; charset=utf-8", {"Content-Encoding": "gzip"})
        rel = "index.html" if path in ("/", "/app") else path.lstrip("/")
        full = os.path.normpath(os.path.join(WEB, rel))
        if not full.startswith(WEB) or not os.path.isfile(full):
            return self.json({"error": "not found"}, 404)
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as f:
            self.send_body(200, f.read(), ctype)

    def do_POST(self):
        url = urlparse(self.path)
        d = self.device
        if url.path == "/api/settings":
            try:
                patch = json.loads(self.body() or b"{}")
            except ValueError:
                return self.json({"error": "expected a JSON object"}, 400)
            patch.pop("persist", None)
            if "rotation" in patch:
                patch["rotation"] = int(round(patch["rotation"])) % 360
            merge(d.settings, patch)
            time.sleep(0.05)  # the device is not instant
            return self.json(d.state())
        if url.path == "/api/roads":
            ctype = self.headers.get("Content-Type", "")
            raw = self.body()
            msg = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
                b"Content-Type: " + ctype.encode() + b"\r\n\r\n" + raw)
            data = None
            for part in msg.iter_parts():
                if part.get_filename():
                    data = part.get_payload(decode=True)
            if not data or data[:4] != b"PRRD":
                return self.json({"error": "not a road map file"}, 400)
            expected = parse_qs(url.query).get("size", ["0"])[0]
            if expected and int(expected) != len(data):
                return self.json({"error": "size mismatch"}, 400)
            time.sleep(min(3, len(data) / 150000))  # flash write time
            d.roads = data
            return self.json(d.state())
        if url.path == "/api/restart":
            return self.json({"restarting": True})
        return self.json({"error": "not found"}, 404)

    def do_DELETE(self):
        if urlparse(self.path).path == "/api/roads":
            self.device.roads = None
            return self.json(self.device.state())
        return self.json({"error": "not found"}, 404)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--bundled", action="store_true", help="serve the inlined, gzipped page")
    ap.add_argument("--setup-mode", action="store_true", help="pretend to be on the setup AP")
    args = ap.parse_args()
    Handler.device = Device(args.setup_mode)
    Handler.bundled = bundled_page() if args.bundled else None
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Plane Radar mock: http://127.0.0.1:{args.port}/  ({len(AIRPORTS)} airports loaded)")
    server.serve_forever()


if __name__ == "__main__":
    main()
