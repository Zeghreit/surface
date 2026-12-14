#!/usr/bin/env python3
"""Build the self-contained index.html from src/index.template.html + CSS + JS.

Kubik ships as one HTML file; Surface does the same so the repo root can be
served by any static server (python -m http.server / GitHub Pages) with no
build step on the user's side. Run this after editing src/*:
    py build.py
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"


def main() -> int:
    template = (SRC / "index.template.html").read_text(encoding="utf-8")
    css = (SRC / "surface.css").read_text(encoding="utf-8")
    js = (SRC / "app.js").read_text(encoding="utf-8")
    if "</style>" in css.lower():
        raise SystemExit("surface.css contains </style>; cannot inline safely")
    if "</script>" in js.lower():
        raise SystemExit("app.js contains </script>; cannot inline safely")
    html = template.replace("/*__SURFACE_CSS__*/", css).replace("/*__SURFACE_JS__*/", js)
    (ROOT / "index.html").write_text(html, encoding="utf-8", newline="\n")
    print(f"built index.html ({len(html)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
