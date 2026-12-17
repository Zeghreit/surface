#!/usr/bin/env python3
"""Surface — local server and Gemini Nano Banana bridge.

Serves the self-contained editor from this folder and exposes JSON routes:

  GET  /api/health   -> {ok, version, banana: {ready, mode, label, detail}}
  POST /api/banana   -> {prompt, image?: dataURL} -> {ok, image: dataURL, text}
  GET  /api/marks/load?image=<path> -> {ok, marks, sidecar} (404 when absent)
  POST /api/marks/save {image|name+out_dir, marks} -> {ok, path, marks}
  POST /api/split_by_masks {image, marks, out_dir?, style_prompt?, extra_prompt?,
                            model?, options?, dry_run?, force?, want_data?,
                            part_ids?, timeout_s?, task_id?, follow_up?}
  POST /api/split_cancel {task_id} -> cancels the active split generation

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


def mock_edit(prompt: str, has_image: bool, expect: int = 1) -> tuple[list[str], str]:
    expect = max(1, int(expect or 1))
    images: list[str] = []
    if ("COLORED SEGMENTATION MASK" in prompt.upper()
            or "MAKE COLOR MASK OF PARTS MARKED BY DOTS" in prompt.upper()):
        try:
            from io import BytesIO
            from PIL import Image, ImageDraw
            colors = []
            for c in re.findall(r"#[0-9a-fA-F]{6}", prompt):
                c = c.lower()
                if c != "#000000" and c not in colors:
                    colors.append(c)
            if not colors:
                try:
                    import surface_marks  # type: ignore
                    colors = [str(c).lower() for c in surface_marks.DEFAULT_PALETTE]
                except Exception:
                    colors = ["#39ff14", "#00e5ff", "#ff4dd8", "#ffe14d", "#ff5a2a"]
            size = 512
            im = Image.new("RGB", (size, size), (0, 0, 0))
            draw = ImageDraw.Draw(im)
            if colors:
                n = len(colors)
                x0, x1 = 32, size - 32
                y0, y1 = 32, size - 32
                step = (x1 - x0) / n
                for i, c in enumerate(colors):
                    draw.rectangle([int(x0 + i * step), y0, int(x0 + (i + 1) * step) - 1, y1], fill=c)
            buf = BytesIO()
            im.save(buf, format="PNG")
            images.append("data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii"))
            png = _mock_png()
            for _ in range(max(0, expect - 1)):
                images.append("data:image/png;base64," + base64.b64encode(png).decode("ascii"))
            return images, "mock color mask"
        except Exception:
            pass
    png = _mock_png()
    for _ in range(expect):
        images.append("data:image/png;base64," + base64.b64encode(png).decode("ascii"))
    return images, f"mock edit: {prompt[:120]}"


SPLIT_CANCELS: dict[str, dict] = {}
SPLIT_CANCELS_LOCK = threading.Lock()


def _kill_process(proc) -> None:
    """Kill a bridge worker (and its tree on Windows) so a cancelled generation stops now."""
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
    except Exception:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                           capture_output=True, timeout=5)
        else:
            proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _split_cancel_register(task_id: str) -> dict:
    entry = {"event": threading.Event(), "proc": None}
    with SPLIT_CANCELS_LOCK:
        SPLIT_CANCELS[task_id] = entry
    return entry


def _split_cancel_unregister(task_id: str, entry: dict) -> None:
    with SPLIT_CANCELS_LOCK:
        if SPLIT_CANCELS.get(task_id) is entry:
            SPLIT_CANCELS.pop(task_id, None)


def _split_cancel(task_id: str) -> dict:
    tid = str(task_id or "").strip()
    if not tid:
        raise ValueError("task_id is required")
    with SPLIT_CANCELS_LOCK:
        entry = SPLIT_CANCELS.get(tid)
    if not entry:
        return {"ok": True, "cancelled": False, "task_id": tid, "note": "no active generation for this task"}
    entry["event"].set()
    with SPLIT_CANCELS_LOCK:
        proc = entry.get("proc")
    _kill_process(proc)
    return {"ok": True, "cancelled": True, "task_id": tid}


def assetforge_edit(prompt: str, image_data_url: str | None, af: Path, timeout: float = 600.0,
                    new_chat: bool = False, cancel_event=None, proc_hook=None,
                    retries: int = 0, validate=None, model: str | None = None,
                    skill: str | None = None, expect: int = 1,
                    fetch_url: str | None = None) -> tuple[list[str], str, str]:
    worker = ROOT / "banana_worker.py"
    python = worker_python(af)
    if python is None:
        raise RuntimeError("No Python interpreter found for the AssetForge bridge")
    if cancel_event is not None and cancel_event.is_set():
        raise RuntimeError("Generation cancelled")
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
            "af_dir": str(af), "timeout_ms": int(max(30.0, float(timeout)) * 1000),
            "new_chat": bool(new_chat),
            "retries": int(retries or 0),
            "validate": validate if isinstance(validate, str) else ("image" if validate else ""),
            "model": str(model or ""),
            "skill": str(skill or ""),
            "expect": max(1, int(expect or 1)),
            "fetch_url": str(fetch_url or ""),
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
        proc = subprocess.Popen(
            [str(python), str(worker), str(req_json)],
            cwd=str(af), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        if proc_hook is not None:
            try:
                proc_hook(proc)
            except Exception:
                pass
        if cancel_event is not None and cancel_event.is_set():
            _kill_process(proc)
        timed_out = False
        try:
            try:
                stdout, stderr = proc.communicate(timeout=max(45.0, float(timeout)) + 30.0)
            except subprocess.TimeoutExpired:
                timed_out = True
                _kill_process(proc)
                try:
                    stdout, stderr = proc.communicate(timeout=5)
                except Exception:
                    stdout, stderr = "", ""
        finally:
            if proc_hook is not None:
                try:
                    proc_hook(None)
                except Exception:
                    pass
        if cancel_event is not None and cancel_event.is_set():
            raise RuntimeError("Generation cancelled")
        if timed_out:
            raise RuntimeError(f"AssetForge bridge timed out after {max(45.0, float(timeout)):.0f}s")
        if not out_json.exists():
            tail = ((stderr or "") + "\n" + (stdout or "")).strip()[-1200:]
            raise RuntimeError(f"AssetForge bridge worker failed (exit {proc.returncode}): {tail or 'no output'}")
        res = json.loads(out_json.read_text(encoding="utf-8"))
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "AssetForge bridge returned an error")
        images = res.get("images") or ([res["image"]] if res.get("image") else [])
        if not images:
            raise RuntimeError("AssetForge bridge returned no image")
        return list(images), res.get("text") or "", res.get("url") or str(fetch_url or "")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def gemini_api_edit(prompt: str, image_data_url: str | None, timeout: float | None = None) -> tuple[str, str]:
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
        with urllib.request.urlopen(req, timeout=(timeout or 300)) as resp:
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


def banana_edit(prompt: str, image_data_url: str | None = None, timeout: float | None = None,
                new_chat: bool = False, cancel_event=None, proc_hook=None,
                retries: int = 0, validate=None, model: str | None = None,
                skill: str | None = None, expect: int = 1,
                fetch_url: str | None = None) -> dict:
    mode, af = resolve_mode()
    if mode == "mock":
        if fetch_url:
            raw = _mock_png()
            images, text = ["data:image/png;base64," + base64.b64encode(raw).decode("ascii")], "mock latest image"
        else:
            images, text = mock_edit(prompt, bool(image_data_url), expect)
        url = str(fetch_url or "")
    elif mode == "assetforge":
        assert af is not None
        images, text, url = assetforge_edit(
            prompt, image_data_url, af,
            timeout=(timeout if timeout is not None else 600.0),
            new_chat=new_chat, cancel_event=cancel_event, proc_hook=proc_hook,
            retries=retries, validate=validate, model=model, skill=skill, expect=expect,
            fetch_url=fetch_url,
        )
    elif mode == "gemini-api":
        image, text = gemini_api_edit(prompt, image_data_url, timeout=timeout)
        images = [image]
        url = ""
    else:
        raise RuntimeError("No Banana bridge is ready — " + banana_health().get("detail", ""))
    return {"ok": True, "image": images[0], "images": list(images), "text": text,
            "url": url, "mode": mode,
            "model": gemini_model() if mode == "gemini-api" else ""}


def resolve_image_path(image: str, base_dir: str | Path | None = None) -> Path:
    """Resolve an image path passed over HTTP (absolute, relative, /output/...)."""
    s = str(image or "").strip()
    if not s:
        raise ValueError("image path is required")
    if s.startswith("data:"):
        raise ValueError("a data URL is not a path")
    p = Path(s).expanduser()
    candidates = [p]
    if not p.is_absolute():
        if base_dir:
            candidates.append(Path(base_dir) / p)
        candidates.extend([ROOT / p, ROOT.parent / "assetforge" / p, Path.cwd() / p])
    elif s.startswith("/output/") or s.startswith("\\output\\"):
        af = af_dir()
        if af:
            candidates.append(af / s.lstrip("/\\"))
    for c in candidates:
        try:
            if c.exists():
                return c.resolve()
        except OSError:
            pass
    raise FileNotFoundError(f"image not found: {s}")


def _marks_sidecar_save(image: str, marks, out_dir: str = "", name: str = "") -> dict:
    import surface_marks  # lazy: marks support is independent of the editor static files
    if image:
        try:
            p = resolve_image_path(image)
        except FileNotFoundError:
            if out_dir and name:
                target = Path(out_dir).expanduser()
                if not target.is_absolute():
                    target = ROOT / target
                target.mkdir(parents=True, exist_ok=True)
                sidecar = surface_marks.sidecar_path_for(target / name)
                doc = surface_marks.validate_marks(marks)
                doc["image"] = doc["image"] or name
                sidecar.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                return {"ok": True, "path": str(sidecar), "image": str(target / name), "marks": surface_marks.load_marks(sidecar)}
            raise
    elif out_dir and name:
        target = Path(out_dir).expanduser()
        if not target.is_absolute():
            target = ROOT / target
        target.mkdir(parents=True, exist_ok=True)
        sidecar = surface_marks.sidecar_path_for(target / name)
        doc = surface_marks.validate_marks(marks)
        doc["image"] = doc["image"] or name
        sidecar.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return {"ok": True, "path": str(sidecar), "image": str(target / name), "marks": surface_marks.load_marks(sidecar)}
    else:
        raise ValueError("image path (or name + out_dir) is required")
    sidecar = surface_marks.save_marks_sidecar(p, marks)
    return {"ok": True, "path": str(sidecar), "image": str(p), "marks": surface_marks.load_marks(sidecar)}


def split_part_save(path: str, image_data_url: str, out_dir: str | Path | None = None) -> dict:
    """Replace one generated Split part image with the edited Surface canvas."""
    raw_path = str(path or "").strip()
    if not raw_path:
        raise ValueError("path is required")
    target = Path(raw_path).expanduser()
    if not target.is_absolute():
        target = Path(out_dir) / target if out_dir else ROOT / target
    target = target.resolve()
    if target.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        raise ValueError("path is not an image file")
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(f"generated part not found: {target}")
    mime, raw = parse_data_url(str(image_data_url or ""))
    if mime not in ("image/png", "image/jpeg", "image/webp"):
        raise ValueError("image must be a PNG/JPEG/WebP data URL")
    try:
        from io import BytesIO
        from PIL import Image as _PILImage
        im = _PILImage.open(BytesIO(raw))
        im.load()
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"edited part is not a readable image: {e}") from e
    tmp = target.with_name(target.name + ".tmp")
    try:
        tmp.write_bytes(raw)
        os.replace(tmp, target)
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except Exception:
            pass
    return {"ok": True, "path": str(target), "bytes": target.stat().st_size}


def split_part_refresh(url: str, path: str, out_dir: str | Path | None = None,
                       timeout: float | None = None) -> dict:
    """Pull the newest image from the part's Gemini chat and save it over the part."""
    chat_url = str(url or "").strip()
    if not chat_url:
        raise ValueError("Gemini chat URL is required")
    res = banana_edit("", None, timeout=(timeout or 900.0), fetch_url=chat_url, expect=1)
    images = res.get("images") or ([res.get("image")] if res.get("image") else [])
    if not images:
        raise RuntimeError("Gemini returned no image from that chat")
    saved = split_part_save(path, images[-1], out_dir)
    return {"ok": True, "path": saved["path"], "image": images[-1],
            "url": res.get("url") or chat_url}


def _split_request(body: dict) -> dict:
    import split_by_masks
    dry_run = bool(body.get("dry_run"))
    want_data = bool(body.get("want_data"))
    image = body.get("image")
    if not isinstance(image, str) or not image.strip():
        raise ValueError("image (path or data URL) is required")
    marks = body.get("marks")
    if marks is None:
        marks = body.get("marksPath")
    if marks is None:
        raise ValueError("marks (canonical object or path) is required")
    out_dir = body.get("out_dir") or ""
    if isinstance(out_dir, str) and out_dir.strip():
        od = Path(out_dir).expanduser()
        if not od.is_absolute():
            od = ROOT / od
        out_dir = str(od)
    else:
        out_dir = ""
    temp_dir = None
    task_id = str(body.get("task_id") or "").strip()
    follow_up = body.get("follow_up")
    follow_up = None if follow_up is None else bool(follow_up)
    phase = str(body.get("phase") or "all").strip().lower()
    consume = bool(body.get("consume"))
    consume_reason = str(body.get("consume_reason") or "")
    command = str(body.get("command") or "").strip() or None
    mask_bbox = body.get("mask_bbox")
    if mask_bbox is not None:
        if not isinstance(mask_bbox, list) or len(mask_bbox) != 4:
            raise ValueError("mask_bbox must be [x0,y0,x1,y1]")
        mask_bbox = [float(v) for v in mask_bbox]
    cancel_entry = _split_cancel_register(task_id) if task_id else None

    def _proc_hook(proc):
        if cancel_entry is None:
            return
        with SPLIT_CANCELS_LOCK:
            cancel_entry["proc"] = proc
        if proc is not None and cancel_entry["event"].is_set():
            _kill_process(proc)

    try:
        if image.startswith("data:"):
            mime, raw = parse_data_url(image)
            ext = MIME_EXT.get(mime, ".png")
            name = str(body.get("imageName") or "image").replace("\\", "/").split("/")[-1]
            stem = Path(name).stem or "image"
            stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._") or "image"
            temp_dir = Path(tempfile.mkdtemp(prefix="surface_split_"))
            img_path = temp_dir / (stem + ext)
            img_path.write_bytes(raw)
            if not out_dir:
                out_dir = str(ROOT / "out" / "split" / stem)
        else:
            img_path = resolve_image_path(image)
        options = body.get("options")
        if options is not None and not isinstance(options, dict):
            raise ValueError("options must be a JSON object")
        part_ids = body.get("part_ids")
        if part_ids is not None and not isinstance(part_ids, list):
            raise ValueError("part_ids must be a list of group ids")
        timeout_s = body.get("timeout_s")
        timeout_s = None if timeout_s in (None, "") else float(timeout_s)
        result = split_by_masks.split_by_masks(
            str(img_path), marks=marks, out_dir=(out_dir or None),
            style_prompt=str(body.get("style_prompt") or ""),
            extra_prompt=str(body.get("extra_prompt") or ""),
            model=body.get("model"),
            options=options,
            dry_run=dry_run, force=bool(body.get("force")),
            part_ids=part_ids, timeout_s=timeout_s,
            follow_up=follow_up,
            phase=phase, mask_bbox=mask_bbox,
            consume=consume, consume_reason=consume_reason,
            command=command,
            cancel_event=(cancel_entry["event"] if cancel_entry else None),
            proc_hook=(_proc_hook if cancel_entry else None),
        )
        if not dry_run:
            try:
                log_dir = ROOT / "out" / "split"
                log_dir.mkdir(parents=True, exist_ok=True)
                log_entry = {
                    "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "image": img_path.name,
                    "phase": phase,
                    "part_ids": part_ids,
                    "follow_up": follow_up,
                    "ok": result.get("ok"),
                    "cancelled": result.get("cancelled"),
                    "parts": [
                        {"id": p.get("id"), "label": p.get("label"),
                         "images": p.get("images"), "error": p.get("error")}
                        for p in (result.get("parts") or [])
                    ],
                    "errors": result.get("errors") or [],
                }
                with (log_dir / "_requests.log").open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(log_entry, ensure_ascii=False) + "\n")
            except Exception:
                pass
        if want_data:
            mask_info = result.get("mask")
            if isinstance(mask_info, dict) and mask_info.get("path"):
                try:
                    raw = Path(mask_info["path"]).read_bytes()
                    mask_info["data_url"] = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
                except Exception:
                    pass
            for part in result.get("parts") or []:
                data_urls = []
                for p in part.get("images") or []:
                    try:
                        raw = Path(p).read_bytes()
                        data_urls.append("data:image/png;base64," + base64.b64encode(raw).decode("ascii"))
                    except Exception:
                        pass
                if data_urls:
                    part["images_data"] = data_urls
        return result
    finally:
        if cancel_entry is not None:
            _split_cancel_unregister(task_id, cancel_entry)
        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)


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
        split = urllib.parse.urlsplit(self.path)
        path = split.path
        if path == "/api/health":
            self._json(200, {"ok": True, "version": VERSION, "banana": banana_health()})
            return
        if path == "/api/marks/load":
            try:
                q = urllib.parse.parse_qs(split.query)
                image = (q.get("image") or [""])[0]
                if not image:
                    raise ValueError("image query parameter is required")
                p = resolve_image_path(image)
                import surface_marks
                sidecar = surface_marks.sidecar_path_for(p)
                if not sidecar.exists():
                    self._json(404, {"ok": False, "error": "sidecar not found", "image": str(p), "sidecar": str(sidecar)})
                    return
                self._json(200, {"ok": True, "image": str(p), "sidecar": str(sidecar), "marks": surface_marks.load_marks(sidecar)})
            except (ValueError, FileNotFoundError) as e:
                self._json(404, {"ok": False, "error": str(e)})
            except Exception as e:
                self._json(500, {"ok": False, "error": str(e)[:2000]})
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
        if path not in ("/api/banana", "/api/marks/save", "/api/split_by_masks",
                        "/api/split_cancel", "/api/split_part_save",
                        "/api/split_part_refresh"):
            self._json(404, {"ok": False, "error": "unknown route"})
            return
        try:
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > MAX_BODY:
                raise ValueError("request body is missing or too large")
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(body, dict):
                raise ValueError("JSON body must be an object")
            if path == "/api/banana":
                prompt = str(body.get("prompt") or "").strip()
                if not prompt:
                    raise ValueError("prompt is required")
                if len(prompt) > 4000:
                    raise ValueError("prompt is too long")
                image = body.get("image")
                if image is not None and not isinstance(image, str):
                    raise ValueError("image must be a data URL string")
                result = banana_edit(prompt, image)
            elif path == "/api/marks/save":
                result = _marks_sidecar_save(
                    str(body.get("image") or ""), body.get("marks"),
                    str(body.get("out_dir") or ""), str(body.get("name") or ""),
                )
            elif path == "/api/split_cancel":
                result = _split_cancel(body.get("task_id"))
            elif path == "/api/split_part_save":
                result = split_part_save(body.get("path"), body.get("image"),
                                         body.get("out_dir"))
            elif path == "/api/split_part_refresh":
                result = split_part_refresh(body.get("url"), body.get("path"),
                                            body.get("out_dir"), body.get("timeout_s"))
            else:
                result = _split_request(body)
            self._json(200, result)
        except (ValueError, FileNotFoundError) as e:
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
