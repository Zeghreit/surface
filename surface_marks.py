#!/usr/bin/env python3
"""Surface marks — canonical JSON v1 helpers (normalize, sidecar load/save, slug).

Canonical marks document:
{
  "version": 1,
  "image": "relative or file name",
  "width": 1024,
  "height": 1536,
  "groups": [
    {"id": "g1", "color": "#39ff14", "label": "head",
     "points": [[0.512, 0.061], ...]}
  ]
}
Points are normalized [x, y] in 0..1 relative to the image of width x height.
Sidecar for image <dir>/<stem>.<ext> is <dir>/<stem>.marks.json.
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

MARKS_VERSION = 1
DEFAULT_PALETTE = [
    "#39ff14", "#00e5ff", "#ff4dd8", "#ffe14d", "#ff5a2a",
    "#ff2e2e", "#4d7cff", "#ffffff", "#b06cff", "#a0ffc8",
]

_TRANSLIT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "h", "ц": "c", "ч": "ch", "ш": "sh", "щ": "sch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}


def slugify(value, fallback: str = "part") -> str:
    """ASCII lowercase with underscores; deterministic and safe as a file stem."""
    s = str(value or "").strip().lower()
    out = []
    for ch in s:
        if ch in _TRANSLIT:
            out.append(_TRANSLIT[ch])
        elif ("a" <= ch <= "z") or ("0" <= ch <= "9"):
            out.append(ch)
        else:
            out.append("_")
    slug = re.sub(r"_+", "_", "".join(out)).strip("_")
    if not slug:
        slug = re.sub(r"_+", "_", re.sub(r"[^a-z0-9]+", "_", str(fallback or "part").lower())).strip("_")
    return slug or "part"


def normalize_color(color, index: int = 0) -> str:
    s = str(color or "").strip()
    m = re.fullmatch(r"#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})", s)
    if not m:
        return DEFAULT_PALETTE[index % len(DEFAULT_PALETTE)]
    h = m.group(1).lower()
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return "#" + h


def _round4(v: float) -> float:
    return round(float(v), 4)


def validate_marks(marks, *, drop_empty: bool = True) -> dict:
    """Return a canonical v1 copy; raises ValueError on a malformed document."""
    if not isinstance(marks, dict):
        raise ValueError("marks must be a JSON object")
    raw_groups = marks.get("groups")
    if raw_groups is None:
        raw_groups = []
    if not isinstance(raw_groups, list):
        raise ValueError("marks.groups must be a list")
    groups = []
    seen_ids = set()
    for i, g in enumerate(raw_groups):
        if not isinstance(g, dict):
            continue
        kind = "skip" if str(g.get("kind") or "") == "skip" else ""
        color = "#000000" if kind == "skip" else normalize_color(g.get("color"), i)
        raw_label = g.get("label")
        label = "" if raw_label is None else str(raw_label)
        gid = str(g.get("id") or "").strip() or f"g{i + 1}"
        while gid in seen_ids:
            gid = gid + "_"
        points = []
        raw_points = g.get("points") or []
        if not isinstance(raw_points, list):
            continue
        for pt in raw_points:
            if not isinstance(pt, (list, tuple)) or len(pt) < 2:
                continue
            try:
                x = float(pt[0]); y = float(pt[1])
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(x) and math.isfinite(y)):
                continue
            points.append([_round4(max(0.0, min(1.0, x))), _round4(max(0.0, min(1.0, y)))])
        if drop_empty and not points:
            continue
        seen_ids.add(gid)
        group = {"id": gid, "color": color, "label": label, "points": points}
        if kind:
            group["kind"] = kind
        groups.append(group)
    try:
        width = int(round(float(marks.get("width") or 0)))
    except (TypeError, ValueError):
        width = 0
    try:
        height = int(round(float(marks.get("height") or 0)))
    except (TypeError, ValueError):
        height = 0
    return {
        "version": MARKS_VERSION,
        "image": str(marks.get("image") or ""),
        "width": max(0, width),
        "height": max(0, height),
        "groups": groups,
    }


def marks_point_count(marks: dict | None) -> int:
    if not marks:
        return 0
    return sum(len(g.get("points") or []) for g in marks.get("groups") or [])


def load_marks(source, base_dir: str | Path | None = None) -> dict:
    """Load marks from a dict, a JSON file path, or a JSON string."""
    if isinstance(source, dict):
        return validate_marks(source)
    if isinstance(source, Path) or (isinstance(source, str) and not source.lstrip().startswith("{")):
        p = Path(source).expanduser()
        if not p.exists() and base_dir is not None:
            alt = Path(base_dir) / p
            if alt.exists():
                p = alt
        if not p.exists():
            raise FileNotFoundError(str(p))
        return validate_marks(json.loads(p.read_text(encoding="utf-8-sig")))
    if isinstance(source, str):
        return validate_marks(json.loads(source))
    raise ValueError("marks must be an object, a path, or a JSON string")


def sidecar_path_for(image_path: str | Path) -> Path:
    p = Path(image_path)
    return p.with_name(p.stem + ".marks.json")


def save_marks_sidecar(image_path: str | Path, marks: dict) -> Path:
    """Write <image_stem>.marks.json next to image_path; returns the sidecar path."""
    doc = validate_marks(marks)
    if not doc["image"]:
        doc["image"] = Path(image_path).name
    path = sidecar_path_for(image_path)
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def load_marks_sidecar(image_path: str | Path) -> dict | None:
    path = sidecar_path_for(image_path)
    if not path.exists():
        return None
    return load_marks(path)


def effective_label(group: dict) -> str:
    """User label, or the colour / id fallback when the label is empty."""
    label = str(group.get("label") or "").strip()
    if label:
        return label
    return str(group.get("color") or "").strip() or str(group.get("id") or "").strip() or "part"
