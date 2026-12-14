#!/usr/bin/env python3
"""Surface — local server and Gemini Nano Banana bridge.

Serves the self-contained editor from this folder and exposes two JSON routes:

  GET  /api/health   -> {ok, version, banana: {ready, mode, label, detail}}
  POST /api/banana   -> {prompt, image?: dataURL} -> {ok, image: dataURL, text}

The Banana bridge has three modes:
  assetforge  uses AssetForge's logged-in Gemini web session (AF Chrome profile)
  gemini-api  calls the Gemini API with GEMINI_API_KEY / GOOGLE_API_KEY
  mock        deterministic test image, no network (--mock-banana)

Select one explicitly with SURFACE_BANANA=assetforge|gemini-api|mock|auto.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VERSION = "0.1.0"
MAX_BODY = 64 * 1024 * 1024
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/tokens-kubik.css": ("tokens-kubik.css", "text/css; charset=utf-8"),
}
MIME_EXT = {
    "image/png": ".png", "image/jpeg": ".jpg", "image/jpg": ".jpg",
    "image/webp": ".webp", "image/gif": ".gif",
}
DATA_URL_RE = re.compile(r"^data:(image/[a-zA-Z0-9.+-]+);base64,(.+)$", re.S)


def load_dotenv() -> None:
    """Load KEY=VALUE lines from .env next to this server without ever printing them."""
    p = ROOT / ".env"
    if not p.exists():
        return
    try:
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v
    except Exception:
        pass


def af_dir() -> Path | None:
    env = os.environ.get("SURFACE_ASSETFORGE_DIR", "").strip()
    candidates = []
    if env:
        candidates.append(Path(env))
    candidates.extend([ROOT.parent / "assetforge", Path(r"C:\Users\a.bodrov\Projects\assetforge")])
    for c in candidates:
        try:
            if (c / "assetforge" / "providers" / "gemini.py").exists():
                return c
        except Exception:
            pass
    return None


def worker_python(af: Path) -> Path | None:
    env = os.environ.get("SURFACE_BANANA_PY", "").strip()
    candidates = []
    if env:
        candidates.append(Path(env))
    local = os.environ.get("LOCALAPPDATA", "")
    if local:
        candidates.extend([
            Path(local) / "Programs" / "Python" / "Python312" / "python.exe",
            Path(local) / "Programs" / "Python" / "Python313" / "python.exe",
            Path(local) / "Programs" / "Python" / "Python311" / "python.exe",
        ])
    candidates.extend([af / ".venv" / "Scripts" / "python.exe", Path(sys.executable)])
    for c in candidates:
        try:
            if c.exists():
                return c
        except Exception:
            pass
    return None


def has_gemini_key() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))


def gemini_model() -> str:
    return os.environ.get("SURFACE_GEMINI_MODEL", "gemini-2.5-flash-image").strip() or "gemini-2.5-flash-image"


def resolve_mode() -> tuple[str, Path | None]:
    forced = os.environ.get("SURFACE_BANANA", "auto").strip().lower() or "auto"
    af = af_dir()
    if forced == "mock":
        return "mock", af
    if forced == "gemini-api":
        return ("gemini-api", af) if has_gemini_key() else ("none", af)
    if forced == "assetforge":
        ok = bool(af) and worker_python(af) is not None and (ROOT / "banana_worker.py").exists()
        return ("assetforge", af) if ok else ("none", af)
    # auto: prefer AssetForge's logged-in Gemini web session when available
    if af and worker_python(af) is not None and (ROOT / "banana_worker.py").exists():
        return "assetforge", af
    if has_gemini_key():
        return "gemini-api", af
    return "none", af


def banana_health() -> dict:
    mode, af = resolve_mode()
    if mode == "mock":
        return {"ready": True, "mode": "mock", "label": "Mock bridge · test",
                "detail": "Test mode: returns a deterministic generated image, no network."}
    if mode == "gemini-api":
        return {"ready": True, "mode": "gemini-api",
                "label": f"Nano Banana · {gemini_model()}",
                "detail": "Uses GEMINI_API_KEY with the Gemini image generation API."}
    if mode == "assetforge":
        return {"ready": True, "mode": "assetforge", "label": "Gemini web · AssetForge bridge",
                "detail": f"Uses AssetForge's logged-in Gemini session via {af}."}
    detail = ("No Banana bridge configured. Set SURFACE_BANANA=assetforge with an AssetForge checkout "
              "and its logged-in AF Chrome, or set GEMINI_API_KEY for the Gemini API.")
    return {"ready": False, "mode": "none", "label": "Bridge offline", "detail": detail}


def parse_data_url(data_url: str) -> tuple[str, bytes]:
    m = DATA_URL_RE.match(data_url or "")
    if not m:
        raise ValueError("image must be a base64 data URL (image/png, image/jpeg, image/webp, image/gif)")
    mime = m.group(1).lower()
    raw = base64.b64decode(m.group(2))
    if not raw:
        raise ValueError("empty image")
    return mime, raw


def _mock_png(w: int = 256, h: int = 256) -> bytes:
    """Pure-stdlib PNG: a two-hue checker so tests can prove a new layer arrived."""
    rows = bytearray()
    colors = [(255, 82, 48), (217, 255, 61), (11, 13, 16), (70, 225, 255)]
    cell = 32
    for y in range(h):
        rows.append(0)
        for x in range(w):
            c = colors[((x // cell) + (y // cell)) % len(colors)]
            rows.extend(c)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(rows), 9))
            + chunk(b"IEND", b""))


def mock_edit(prompt: str, has_image: bool) -> tuple[str, str]:
    png = _mock_png()
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii"), f"mock edit: {prompt[:120]}"


def assetforge_edit(prompt: str, image_data_url: str | None, af: Path) -> tuple[str, str]:
    worker = ROOT / "banana_worker.py"
    python = worker_python(af)
    if python is None:
        raise RuntimeError("No Python interpreter found for the AssetForge bridge")
    tmp = Path(tempfile.mkdtemp(prefix="surface_banana_"))
    try:
        input_path = ""
        if image_data_url:
            mime, raw = parse_data_url(image_data_url)
            inp = tmp / ("input" + MIME_EXT.get(mime, ".png"))
            inp.write_bytes(raw)
            input_path = str(inp)
        out_json = tmp / "result.json"
        req_json = tmp / "request.json"
        req_json.write_text(json.dumps({
            "prompt": prompt, "input": input_path, "out": str(out_json),
            "af_dir": str(af),
        }), encoding="utf-8")
        env = os.environ.copy()
        site = af / ".venv" / "Lib" / "site-packages"
        paths = [str(af)]
        if site.exists():
            paths.append(str(site))
        existing = env.get("PYTHONPATH")
        if existing:
            paths.append(existing)
        env["PYTHONPATH"] = os.pathsep.join(paths)
        env["SURFACE_AF_DIR"] = str(af)
        env["PYTHONUTF8"] = "1"
        proc = subprocess.run(
            [str(python), str(worker), str(req_json)],
            cwd=str(af), env=env, capture_output=True, text=True, timeout=600,
        )
        if not out_json.exists():
            tail = ((proc.stderr or "") + "\n" + (proc.stdout or "")).strip()[-1200:]
            raise RuntimeError(f"AssetForge bridge worker failed (exit {proc.returncode}): {tail or 'no output'}")
        res = json.loads(out_json.read_text(encoding="utf-8"))
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "AssetForge bridge returned an error")
        return res["image"], res.get("text") or ""
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def gemini_api_edit(prompt: str, image_data_url: str | None) -> tuple[str, str]:
    key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not key:
        raise RuntimeError("GEMINI_API_KEY is not set")
    model = gemini_model()
    parts: list[dict] = [{"text": prompt}]
    if image_data_url:
        mime, raw = parse_data_url(image_data_url)
        parts.append({"inline_data": {"mime_type": mime, "data": base64.b64encode(raw).decode("ascii")}})
    body = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {"responseModalities": ["TEXT", "IMAGE"]},
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model)}:generateContent"
    req = urllib.request.Request(
        url, data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": key}, method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")[:800]
        except Exception:
            pass
        raise RuntimeError(f"Gemini API HTTP {e.code}: {detail}") from e
    texts = []
    for cand in data.get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            if part.get("text"):
                texts.append(part["text"])
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
                return f"data:{mime};base64,{inline['data']}", "\n".join(texts)
    feedback = data.get("promptFeedback") or {}
    reason = feedback.get("blockReason") or "no image in response"
    raise RuntimeError(f"Gemini API returned no image ({reason})")


def banana_edit(prompt: str, image_data_url: str | None) -> dict:
    mode, af = resolve_mode()
    if mode == "mock":
        image, text = mock_edit(prompt, bool(image_data_url))
    elif mode == "assetforge":
        assert af is not None
        image, text = assetforge_edit(prompt, image_data_url, af)
    elif mode == "gemini-api":
        image, text = gemini_api_edit(prompt, image_data_url)
    else:
        raise RuntimeError("No Banana bridge is ready — " + banana_health().get("detail", ""))
    return {"ok": True, "image": image, "text": text, "mode": mode, "model": gemini_model() if mode == "gemini-api" else ""}


class Handler(BaseHTTPRequestHandler):
    server_version = "Surface/" + VERSION

    def _cors(self) -> None:
        # A statically hosted Surface (python -m http.server, GitHub Pages) may
        # point its Banana panel at this local bridge from another origin.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, status: int, obj: dict) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _file(self, path: Path, ctype: str) -> None:
        try:
            raw = path.read_bytes()
        except Exception:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/health":
            self._json(200, {"ok": True, "version": VERSION, "banana": banana_health()})
            return
        if path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if path in STATIC:
            name, ctype = STATIC[path]
            self._file(ROOT / name, ctype)
            return
        self.send_error(404, "Not found")

    def do_POST(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path != "/api/banana":
            self._json(404, {"ok": False, "error": "unknown route"})
            return
        try:
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > MAX_BODY:
                raise ValueError("request body is missing or too large")
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            prompt = str(body.get("prompt") or "").strip()
            if not prompt:
                raise ValueError("prompt is required")
            if len(prompt) > 4000:
                raise ValueError("prompt is too long")
            image = body.get("image")
            if image is not None and not isinstance(image, str):
                raise ValueError("image must be a data URL string")
            result = banana_edit(prompt, image)
            self._json(200, result)
        except ValueError as e:
            self._json(400, {"ok": False, "error": str(e)})
        except Exception as e:
            self._json(500, {"ok": False, "error": str(e)[:3000]})

    def log_message(self, fmt: str, *args) -> None:
        # Keep the console quiet for static hits; report API calls and errors only.
        msg = fmt % args
        if "/api/" in msg or " 404 " in msg:
            print("[surface]", msg, flush=True)


def main(argv: list[str] | None = None) -> int:
    load_dotenv()
    ap = argparse.ArgumentParser(description="Surface image editor server")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=int(os.environ.get("SURFACE_PORT", "8768")))
    ap.add_argument("--no-browser", action="store_true", help="do not open the browser")
    ap.add_argument("--mock-banana", action="store_true", help="use the deterministic mock Banana bridge")
    ap.add_argument("--version", action="store_true")
    args = ap.parse_args(argv)
    if args.version:
        print(VERSION)
        return 0
    if args.mock_banana:
        os.environ["SURFACE_BANANA"] = "mock"
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}/"
    health = banana_health()
    print(f"Surface {VERSION} -> {url}", flush=True)
    print(f"Banana bridge: {health['label']} ({'ready' if health['ready'] else 'offline'})", flush=True)
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
