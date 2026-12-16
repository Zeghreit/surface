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
import sys
import tempfile
from pathlib import Path


def main() -> int:
    req = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out = Path(req["out"])
    tmp = None
    try:
        af = Path(req.get("af_dir") or os.environ["SURFACE_AF_DIR"])
        if str(af) not in sys.path:
            sys.path.insert(0, str(af))
        # Make sure AssetForge's own output directory is not polluted by a
        # Surface prompt edit: its provider saves through out_path().
        import assetforge.config as afcfg  # type: ignore

        tmp = Path(tempfile.mkdtemp(prefix="surface_banana_out_"))
        afcfg.CFG["output_dir"] = str(tmp)
        from assetforge.providers import gemini  # type: ignore

        refs = [req["input"]] if req.get("input") else []
        timeout_ms = req.get("timeout_ms")
        new_chat = bool(req.get("new_chat"))
        res = asyncio.run(gemini.generate(
            req["prompt"], refs=refs, name="banana", new_chat=new_chat, expect=1,
            timeout_ms=(int(timeout_ms) if timeout_ms else None)
        ))
        images = res.get("images") or []
        if not images:
            text = (res.get("text") or "").strip()[:600]
            raise RuntimeError("Gemini returned no image" + (": " + text if text else ""))
        p = Path(images[0]["path"])
        raw = p.read_bytes()
        suffix = p.suffix.lower()
        mime = "image/png" if suffix == ".png" else "image/jpeg" if suffix in (".jpg", ".jpeg") else "image/webp" if suffix == ".webp" else "image/png"
        result = {
            "ok": True,
            "image": f"data:{mime};base64," + base64.b64encode(raw).decode("ascii"),
            "text": (res.get("text") or "")[:2000],
            "mode": "assetforge",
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
