#!/usr/bin/env python3
"""Worker that calls AssetForge's logged-in Gemini provider from Surface.

Runs in a separate interpreter so Surface itself needs no Playwright dependency.
The request JSON carries prompt / input image path / output path / AF directory.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def _node_usable(path: str) -> bool:
    """Playwright's driver needs a Node that can actually create temp dirs."""
    try:
        probe = (
            "const fs=require('fs'),os=require('os'),path=require('path');"
            "const d=fs.mkdtempSync(path.join(os.tmpdir(),'surface-node-check-'));"
            "fs.rmdirSync(d);process.stdout.write(process.version)"
        )
        r = subprocess.run([path, "-e", probe], capture_output=True, text=True, timeout=10)
        if r.returncode != 0:
            return False
        ver = (r.stdout or "").strip()
        if not ver.startswith("v"):
            return False
        return int(ver[1:].split(".")[0]) >= 18
    except Exception:
        return False


def ensure_playwright_node(af: Path | None = None) -> str | None:
    """Pick a working Node for Playwright.

    Playwright bundles its own node.exe under AF's .venv. When that file lives
    in a folder moved/re-ACLed by another process it can fail every write with
    EPERM (mkdtemp). The system Node is normally fine; if it is missing we copy
    the bundled node.exe to a clean LocalAppData location and use that copy.
    """
    forced = os.environ.get("PLAYWRIGHT_NODEJS_PATH", "").strip()
    if forced:
        return forced
    candidates = [
        os.environ.get("SURFACE_NODE_EXE", ""),
        shutil.which("node") or "",
        r"D:\Program Files\nodejs\node.exe",
        r"C:\Program Files\nodejs\node.exe",
        r"C:\Program Files (x86)\nodejs\node.exe",
    ]
    for cand in candidates:
        if cand and Path(cand).exists() and _node_usable(cand):
            os.environ["PLAYWRIGHT_NODEJS_PATH"] = cand
            return cand
    if af is not None:
        bundled = af / ".venv" / "Lib" / "site-packages" / "playwright" / "driver" / "node.exe"
        if bundled.exists():
            local = Path(os.environ.get("LOCALAPPDATA", tempfile.gettempdir())) / "Surface" / "playwright-node.exe"
            try:
                local.parent.mkdir(parents=True, exist_ok=True)
                if not local.exists() or local.stat().st_size != bundled.stat().st_size:
                    shutil.copy2(str(bundled), str(local))
                if _node_usable(str(local)):
                    os.environ["PLAYWRIGHT_NODEJS_PATH"] = str(local)
                    return str(local)
            except Exception:
                pass
    return None


def main() -> int:
    req = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out = Path(req["out"])
    tmp = None
    try:
        af = Path(req.get("af_dir") or os.environ["SURFACE_AF_DIR"])
        if str(af) not in sys.path:
            sys.path.insert(0, str(af))
        ensure_playwright_node(af)
        # Make sure AssetForge's own output directory is not polluted by a
        # Surface prompt edit: its provider saves through out_path().
        import assetforge.config as afcfg  # type: ignore

        tmp = Path(tempfile.mkdtemp(prefix="surface_banana_out_"))
        afcfg.CFG["output_dir"] = str(tmp)
        from assetforge.providers import gemini  # type: ignore

        refs = [req["input"]] if req.get("input") else []
        timeout_ms = req.get("timeout_ms")
        new_chat = bool(req.get("new_chat"))
        retries = int(req.get("retries") or 0)
        validate = req.get("validate") or None
        model = req.get("model") or None
        skill = req.get("skill") or None
        expect = max(1, int(req.get("expect") or 1))
        fetch_url = str(req.get("fetch_url") or "").strip()
        if fetch_url:
            res = asyncio.run(gemini.fetch_latest_image(fetch_url, name="banana"))
        else:
            res = asyncio.run(gemini.generate(
                req["prompt"], refs=refs, name="banana", new_chat=new_chat, expect=expect,
                timeout_ms=(int(timeout_ms) if timeout_ms else None),
                retries=retries, validate=validate, model=model, skill=skill,
            ))
        images = res.get("images") or []
        if not images:
            text = (res.get("text") or "").strip()[:600]
            raise RuntimeError("Gemini returned no image" + (": " + text if text else ""))
        data_urls = []
        for item in images:
            p = Path(item["path"])
            raw = p.read_bytes()
            suffix = p.suffix.lower()
            mime = "image/png" if suffix == ".png" else "image/jpeg" if suffix in (".jpg", ".jpeg") else "image/webp" if suffix == ".webp" else "image/png"
            data_urls.append(f"data:{mime};base64," + base64.b64encode(raw).decode("ascii"))
        result = {
            "ok": True,
            "image": data_urls[0],
            "images": data_urls,
            "text": (res.get("text") or "")[:2000],
            "mode": "assetforge",
            "url": res.get("url") or fetch_url,
        }
    except Exception as e:  # noqa: BLE001 - report every failure to the server
        result = {"ok": False, "error": f"{type(e).__name__}: {e}"[:2500]}
    finally:
        if tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
    out.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
