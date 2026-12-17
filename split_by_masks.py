#!/usr/bin/env python3
"""split_by_masks — generate isolated concept images for marked parts.

Public Python API (stable contract for AF HUB):
    split_by_masks(image, marks=None, out_dir=None, style_prompt="", extra_prompt="",
                   model=None, options=None, dry_run=False, force=False) -> dict

CLI:
    py split_by_masks.py --image concept.png --marks concept.marks.json \
        --out-dir parts --dry-run
    py split_by_masks.py --image concept.png --marks concept.marks.json --mock

Generation reuses Surface's existing Banana bridge (`server.banana_edit`), so no
API key is hardcoded here: SURFACE_BANANA selects assetforge / gemini-api / mock.
Each group becomes a prompt + an overlay reference (original image with colored
markers and a legend), then one concept image per group is saved as
    <image_stem>_<slug(label)>_01.png
(if that file exists and force is false, the next free _NN suffix is used).
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import math
import os
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

_HERE = str(Path(__file__).resolve().parent)
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

from surface_marks import (
    effective_label, load_marks, load_marks_sidecar, normalize_color, slugify,
    validate_marks, DEFAULT_PALETTE, sidecar_path_for,
)

TOOL_NAME = "split_by_masks"
VERSION = "1.0"
EXT = "png"
SPLIT_RETRIES = 3
MASK_PROMPT = "Make color mask of parts marked by dots."
SKILL_NAME = "af-slicer"
MODEL_NAME = "Neon"


# ------------------------------------------------------------------ markers ---

def _font(size: int):
    candidates = [
        "arial.ttf", "DejaVuSans.ttf", "segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf", r"C:\Windows\Fonts\segoeui.ttf",
    ]
    for name in candidates:
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _rgba(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    h = normalize_color(hex_color).lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha


def merged_groups(marks: dict) -> list[dict]:
    """Group points by colour/id defensively (one colour = one part)."""
    out: list[dict] = []
    for g in validate_marks(marks)["groups"]:
        kind = "skip" if g.get("kind") == "skip" else ""
        color = g["color"].lower()
        gid = g["id"]
        hit = None
        for p in out:
            if ((p.get("kind") or "") == kind and p["color"].lower() == color) or p["id"] == gid:
                hit = p
                break
        if hit is None:
            entry = {"id": gid, "color": "#000000" if kind == "skip" else g["color"],
                     "label": g["label"], "points": [list(pt) for pt in g["points"]]}
            if kind:
                entry["kind"] = kind
            out.append(entry)
        else:
            hit["points"].extend(list(pt) for pt in g["points"])
            if not hit.get("label") and g.get("label"):
                hit["label"] = g["label"]
    return out


def analyze_colored_mask(mask_img: Image.Image, groups: list[dict],
                         src_w: int, src_h: int) -> dict:
    """Classify mask pixels by legend colors and report coverage/bbox per group."""
    im = mask_img.convert("RGB")
    mw, mh = im.size
    scale = min(1.0, 384.0 / max(1, mw, mh))
    tw, th = max(1, int(round(mw * scale))), max(1, int(round(mh * scale)))
    thumb = im.resize((tw, th), Image.BILINEAR) if (tw, th) != (mw, mh) else im
    colors = []
    for g in groups:
        h = g["color"].lstrip("#")
        colors.append((int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)))
    stats = [{"count": 0, "minx": tw, "miny": th, "maxx": -1, "maxy": -1} for _ in groups]
    classified = 0
    t2 = 115 * 115
    getter = getattr(thumb, "get_flattened_data", None)
    data = list(getter()) if getter is not None else list(thumb.getdata())
    ncol = len(colors)
    for idx, px in enumerate(data):
        r, g, b = px[0], px[1], px[2]
        best = -1
        bestd = 1 << 30
        for ci in range(ncol):
            cr, cg, cb = colors[ci]
            dr, dg, db = r - cr, g - cg, b - cb
            d = dr * dr + dg * dg + db * db
            if d < bestd:
                bestd = d
                best = ci
                if d == 0:
                    break
        if best >= 0 and bestd <= t2:
            classified += 1
            st = stats[best]
            x = idx % tw
            y = idx // tw
            st["count"] += 1
            if x < st["minx"]:
                st["minx"] = x
            if x > st["maxx"]:
                st["maxx"] = x
            if y < st["miny"]:
                st["miny"] = y
            if y > st["maxy"]:
                st["maxy"] = y
    total = max(1, tw * th)
    parts = {}
    for g, st in zip(groups, stats):
        if st["count"] == 0:
            parts[g["id"]] = {"pixels": 0, "ratio": 0.0, "missing": True,
                              "bbox": None, "bbox_pixels": None}
        else:
            bbox = [round(st["minx"] / tw, 4), round(st["miny"] / th, 4),
                    round((st["maxx"] + 1) / tw, 4), round((st["maxy"] + 1) / th, 4)]
            bpix = [int(round(bbox[0] * src_w)), int(round(bbox[1] * src_h)),
                    int(round(bbox[2] * src_w)), int(round(bbox[3] * src_h))]
            parts[g["id"]] = {"pixels": st["count"], "ratio": round(st["count"] / total, 4),
                              "missing": False, "bbox": bbox, "bbox_pixels": bpix}
    return {"coverage": round(classified / total, 4), "parts": parts, "analyzed_size": [tw, th]}


def _draw_skip_glyph(draw, x: float, y: float, r: float, width: int) -> None:
    draw.ellipse((x - r, y - r, x + r, y + r), fill=(11, 13, 16, 235),
                 outline=(255, 255, 255, 255), width=max(1, int(width)))
    d = r * 0.5
    draw.line((x - d, y - d, x + d, y + d), fill=(255, 255, 255, 255), width=max(1, int(width)))
    draw.line((x - d, y + d, x + d, y - d), fill=(255, 255, 255, 255), width=max(1, int(width)))


def make_overlay_image(img: Image.Image, groups: list[dict], target_id: str | None = None,
                       skip_groups: list[dict] | None = None) -> Image.Image:
    """Original concept + colored part markers + circle-X skip markers + legend."""
    base = img.convert("RGBA")
    w, h = base.size
    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    radius = max(4, int(round(min(w, h) * 0.012)))
    target = next((g for g in groups if g["id"] == target_id), None) if target_id else None
    for g in groups:
        color = _rgba(g["color"], 235)
        is_target = (target is not None and g["id"] == target["id"])
        r = int(round(radius * 1.5)) if target is None else (radius * 2 if is_target else radius)
        for pt in g["points"]:
            x = float(pt[0]) * w
            y = float(pt[1]) * h
            if is_target:
                # bullseye: dark ring, colored fill, white center
                draw.ellipse((x - r * 1.35, y - r * 1.35, x + r * 1.35, y + r * 1.35), fill=(11, 13, 16, 210))
                draw.ellipse((x - r, y - r, x + r, y + r), fill=color, outline=(255, 255, 255, 255), width=max(1, r // 4))
                draw.ellipse((x - r * 0.28, y - r * 0.28, x + r * 0.28, y + r * 0.28), fill=(255, 255, 255, 240))
            else:
                draw.ellipse((x - r, y - r, x + r, y + r), outline=color, width=max(2, r // 3))
                draw.ellipse((x - r * 0.35, y - r * 0.35, x + r * 0.35, y + r * 0.35), fill=color)
    skip_r = int(round(radius * 1.5))
    for g in (skip_groups or []):
        for pt in g.get("points") or []:
            x = float(pt[0]) * w
            y = float(pt[1]) * h
            _draw_skip_glyph(draw, x, y, skip_r, max(2, skip_r // 4))
    # Legend box (top-left), with target emphasized.
    font_size = max(12, min(28, int(min(w, h) * 0.022)))
    font = _font(font_size)
    bold = _font(font_size)
    pad = max(8, font_size // 2)
    sw = font_size
    line_h = int(font_size * 1.45)
    rows = []
    for g in groups:
        rows.append({"kind": "", "color": g["color"], "label": effective_label(g),
                     "is_target": target is not None and g["id"] == target["id"]})
    for g in (skip_groups or []):
        rows.append({"kind": "skip", "color": "#000000", "label": "skip - do not generate",
                     "is_target": False})

    def row_text(row: dict) -> str:
        prefix = "* " if row["is_target"] else "  "
        if row["kind"] == "skip":
            return prefix + "X = skip - do not generate"
        return prefix + f"{row['color']} = {row['label']}"

    box_w = (min(w - pad * 2, max(int(draw.textlength(row_text(r), font=font)) for r in rows)
                 + sw + pad * 3) if rows else 0)
    box_h = line_h * len(rows) + pad * 2
    if box_w > 0 and box_h < h:
        x0, y0 = pad, pad
        draw.rectangle((x0, y0, x0 + box_w, y0 + box_h), fill=(11, 13, 16, 195),
                       outline=(238, 241, 244, 200), width=max(1, font_size // 12))
        for i, row in enumerate(rows):
            yy = y0 + pad + i * line_h
            cx = x0 + pad + sw / 2
            cy = yy + max(1, line_h // 5) + sw / 2
            if row["kind"] == "skip":
                _draw_skip_glyph(draw, cx, cy, sw * 0.42, max(1, font_size // 12))
            else:
                draw.rectangle((x0 + pad, yy + max(1, line_h // 5),
                                x0 + pad + sw, yy + max(1, line_h // 5) + sw),
                               fill=_rgba(row["color"], 255), outline=(255, 255, 255, 220), width=1)
            draw.text((x0 + pad + sw + pad // 2, yy), row_text(row),
                      fill=(238, 241, 244, 255), font=bold)
    return Image.alpha_composite(base, overlay).convert("RGB")

def _overlay_data_url(img: Image.Image, groups: list[dict], target_id: str | None = None,
                      skip_groups: list[dict] | None = None) -> str:
    out = make_overlay_image(img, groups, target_id, skip_groups=skip_groups)
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


# ------------------------------------------------------------------- files ---

def bbox_for_points(points: list, width: int, height: int) -> list[int]:
    xs = [float(p[0]) * width for p in points]
    ys = [float(p[1]) * height for p in points]
    return [int(math.floor(min(xs))), int(math.floor(min(ys))),
            int(math.ceil(max(xs))), int(math.ceil(max(ys)))]


def next_target(out_dir: Path, stem: str, slug: str, ext: str = EXT, force: bool = False) -> Path:
    base = f"{stem}_{slug}"
    if force:
        return out_dir / f"{base}_01.{ext}"
    n = 1
    while True:
        candidate = out_dir / f"{base}_{n:02d}.{ext}"
        if not candidate.exists():
            return candidate
        n += 1


def _part_target(out_path: Path, stem: str, slug: str, used_targets: set[str], force: bool) -> Path:
    target = next_target(out_path, stem, slug, EXT, force)
    if str(target) in used_targets:
        target = next_target(out_path, stem, slug, EXT, False)
        while str(target) in used_targets:
            n = 2
            while True:
                cand = out_path / f"{stem}_{slug}_{n:02d}.{EXT}"
                if str(cand) not in used_targets and not cand.exists():
                    target = cand
                    break
                n += 1
    used_targets.add(str(target))
    return target


def _decode_data_url(data_url: str) -> bytes:
    if not isinstance(data_url, str) or "," not in data_url:
        raise ValueError("generator returned no image data URL")
    return base64.b64decode(data_url.split(",", 1)[1])


def _generate_with_bridge(prompt: str, overlay_data_url: str | None, timeout_s: float | None = None,
                          new_chat: bool = False, attach: bool = True,
                          cancel_event=None, proc_hook=None,
                          retries: int = 0, validate=None, model: str | None = None,
                          skill: str | None = None, expect: int = 1) -> dict:
    """Call Surface's Banana bridge (server.banana_edit) without duplicating keys/config."""
    import server  # local repo module; lazy import avoids circular import at server startup
    server.load_dotenv()
    res = server.banana_edit(
        prompt, (overlay_data_url if attach else None), timeout=timeout_s,
        new_chat=new_chat, cancel_event=cancel_event, proc_hook=proc_hook,
        retries=retries, validate=validate, model=model, skill=skill, expect=expect,
    )
    if not res or not (res.get("images") or res.get("image")):
        raise RuntimeError("Banana bridge returned no image")
    return res


# ------------------------------------------------------------------- public ---


def _cost_for(modes: set, cancelled: bool = False) -> dict:
    if modes and modes <= {"mock"}:
        return {"known": True, "credits": 0, "mode": "mock", "note": "mock bridge: no credits"}
    if cancelled and not modes:
        return {"known": True, "credits": 0, "mode": "cancelled"}
    return {
        "known": False, "credits": None,
        "mode": ",".join(sorted(modes)) if modes else "unknown",
        "note": "Gemini Nano Banana via Surface bridge; billing depends on bridge mode (Gemini web subscription or API key).",
    }


def _cancelled(cancel_event) -> bool:
    return bool(cancel_event is not None and cancel_event.is_set())


def _write_png(raw: bytes, target: Path) -> Image.Image:
    img = Image.open(io.BytesIO(raw))
    img.load()
    if img.mode not in ("RGB", "RGBA"):
        img = img.convert("RGBA")
    tmp_target = target.with_name(target.name + ".tmp")
    try:
        img.save(tmp_target, format="PNG")
        os.replace(tmp_target, target)
    finally:
        try:
            if tmp_target.exists():
                tmp_target.unlink()
        except Exception:
            pass
    return img


def split_by_masks(image, marks=None, out_dir=None, style_prompt: str = "",
                   extra_prompt: str = "", model=None, options=None,
                   dry_run: bool = False, force: bool = False,
                   part_ids=None, timeout_s=None, follow_up: bool | None = None,
                   cancel_event=None, proc_hook=None, phase: str = "all",
                   mask_bbox=None, consume: bool = False,
                   consume_reason: str = "", command: str | None = None) -> dict:
    """One-shot Slicer: one @af-slicer reply returns the colour mask and all parts.

    The skill generates the colour mask first and then every part from it one by
    one, one image per part, without `go on` / `next` follow-ups.  Requesting a
    subset via `part_ids` narrows the overlay/legend to those groups, so a retry
    or redo of one part is just another one-shot request.
    """
    phase = str(phase or "all").strip().lower()
    if phase not in ("all", "mask", "parts"):
        raise ValueError("phase must be 'all', 'mask' or 'parts'")
    image_path = Path(image).expanduser().resolve()
    if not image_path.exists():
        raise FileNotFoundError(f"image not found: {image_path}")
    if marks is None or marks == "":
        marks_obj = load_marks_sidecar(image_path)
        if marks_obj is None:
            raise FileNotFoundError(f"no marks passed and no sidecar: {sidecar_path_for(image_path)}")
    else:
        marks_obj = load_marks(marks, base_dir=image_path.parent)
    all_groups = merged_groups(marks_obj)
    skip_groups = [g for g in all_groups if g.get("kind") == "skip"]
    groups = [g for g in all_groups if g.get("kind") != "skip"]
    if part_ids:
        wanted = {str(pid) for pid in part_ids}
        groups = [g for g in groups if g["id"] in wanted]
    out_path = Path(out_dir).expanduser().resolve() if out_dir else image_path.parent
    try:
        part_timeout = float(timeout_s) if timeout_s is not None else float(os.environ.get("SURFACE_SPLIT_PART_TIMEOUT_S", "240"))
    except (TypeError, ValueError):
        part_timeout = 240.0
    if part_timeout <= 0:
        part_timeout = 240.0
    mask_prompt = MASK_PROMPT
    base_result = {
        "ok": True, "tool": TOOL_NAME, "version": VERSION,
        "image": str(image_path), "out_dir": str(out_path),
        "dry_run": bool(dry_run), "force": bool(force),
        "part_timeout_s": part_timeout,
        "cancelled": False, "phase": phase,
        "mask_prompt": mask_prompt, "mask": None,
        "gemini_url": "",
        "parts": [], "errors": [], "options": options or {}, "model": model,
    }
    if part_ids and not groups:
        base_result.update({"ok": False, "errors": ["no matching part_ids: " + ", ".join(str(x) for x in part_ids)],
                            "cost": {"known": True, "credits": 0, "mode": "none"}})
        return base_result
    if not groups:
        msg = ("marks has no parts to generate (all groups are skip markers)"
               if skip_groups else "marks has no groups with points")
        base_result.update({"ok": False, "errors": [msg],
                            "cost": {"known": True, "credits": 0, "mode": "none"}})
        return base_result
    if not dry_run and cancel_event is not None and cancel_event.is_set():
        base_result.update({"ok": False, "cancelled": True, "errors": ["cancelled"],
                            "cost": {"known": True, "credits": 0, "mode": "cancelled"}})
        return base_result

    stem = image_path.stem
    if dry_run:
        with Image.open(image_path) as im:
            width, height = im.size
        parts = []
        used_targets: set[str] = set()
        for g in groups:
            label = effective_label(g)
            slug = slugify(label, fallback=slugify(g["id"], "part") or "part")
            target = _part_target(out_path, stem, slug, used_targets, force)
            parts.append({
                "id": g["id"], "label": label, "slug": slug, "color": g["color"],
                "points": [list(pt) for pt in g["points"]], "prompt": "", "images": [],
                "bbox": bbox_for_points(g["points"], width, height), "target": str(target),
            })
        base_result.update({
            "ok": True, "parts": parts, "errors": [],
            "cost": {"known": True, "credits": 0, "mode": "dry_run", "note": "dry run: no generation"},
        })
        return base_result

    out_path.mkdir(parents=True, exist_ok=True)
    with Image.open(image_path) as im:
        im.load()
        width, height = im.size
        base_img = im.convert("RGB")
    parts = []
    errors = []
    modes: set[str] = set()
    cancelled = False
    mask_result = None

    try:
        res = _generate_with_bridge(
            MASK_PROMPT, _overlay_data_url(base_img, groups, None, skip_groups=skip_groups), part_timeout,
            new_chat=True, attach=True, cancel_event=cancel_event, proc_hook=proc_hook,
            retries=SPLIT_RETRIES, validate="image", model=MODEL_NAME, skill=SKILL_NAME,
            expect=1 + len(groups))
    except Exception as e:  # noqa: BLE001
        if _cancelled(cancel_event):
            cancelled = True
            errors.append("generation: cancelled")
        else:
            errors.append(f"generation: {type(e).__name__}: {e}")
        base_result.update({"ok": False, "cancelled": cancelled, "parts": [],
                            "errors": errors, "mask": mask_result,
                            "cost": _cost_for(modes, cancelled)})
        return base_result
    if _cancelled(cancel_event):
        cancelled = True
        errors.append("generation: cancelled")
        base_result.update({"ok": False, "cancelled": True, "parts": [],
                            "errors": errors, "mask": mask_result,
                            "cost": {"known": True, "credits": 0, "mode": "cancelled"}})
        return base_result
    gemini_url = str(res.get("url") or "")
    base_result["gemini_url"] = gemini_url
    if res.get("mode"):
        modes.add(str(res.get("mode")))
    data_urls = list(res.get("images") or ([res.get("image")] if res.get("image") else []))

    decoded = []
    for idx, data_url in enumerate(data_urls):
        try:
            raw = _decode_data_url(data_url)
            im = Image.open(io.BytesIO(raw))
            im.load()
        except Exception as e:  # noqa: BLE001
            errors.append(f"image #{idx}: {type(e).__name__}: {e}")
            continue
        try:
            info = analyze_colored_mask(im, groups, base_img.width, base_img.height)
        except Exception as e:  # noqa: BLE001
            errors.append(f"image #{idx}: mask analysis failed: {type(e).__name__}: {e}")
            info = {"coverage": 0.0, "parts": {}}
        found_any = any(not r.get("missing") for r in (info.get("parts") or {}).values())
        score = float(info.get("coverage") or 0.0) if found_any else 0.0
        decoded.append({"raw": raw, "img": im, "info": info, "score": score})

    best = (decoded[0] if decoded and decoded[0]["score"] >= 0.002 else
            max(decoded, key=lambda d: d["score"], default=None))
    if best is None or best["score"] < 0.002:
        errors.append("color mask has no recognizable legend colors")
        base_result.update({"ok": False, "cancelled": False, "parts": [], "errors": errors,
                            "mask": None, "cost": _cost_for(modes, False)})
        return base_result

    mask_target = next_target(out_path, stem, "mask", EXT, force)
    mimg = _write_png(best["raw"], mask_target)
    mask_result = {"path": str(mask_target), "width": mimg.width, "height": mimg.height,
                   "prompt": MASK_PROMPT}
    mask_result.update(best["info"])
    if phase == "mask":
        base_result.update({"ok": True, "cancelled": False, "parts": [], "errors": [],
                            "mask": mask_result, "cost": _cost_for(modes, False)})
        return base_result

    part_entries = [d for d in decoded if d is not best]
    used_targets = set()
    for idx, g in enumerate(groups):
        label = effective_label(g)
        slug = slugify(label, fallback=slugify(g["id"], "part") or "part")
        target = _part_target(out_path, stem, slug, used_targets, force)
        region = (mask_result.get("parts") or {}).get(g["id"])
        target_bbox = region.get("bbox") if region else None
        if target_bbox:
            part_bbox = [int(round(target_bbox[0] * width)), int(round(target_bbox[1] * height)),
                         int(round(target_bbox[2] * width)), int(round(target_bbox[3] * height))]
        else:
            part_bbox = bbox_for_points(g["points"], width, height)
        part = {
            "id": g["id"], "label": label, "slug": slug, "color": g["color"],
            "points": [list(pt) for pt in g["points"]], "prompt": "", "images": [],
            "bbox": part_bbox, "mask_bbox": target_bbox, "target": str(target),
            "gemini_url": gemini_url,
        }
        entry = part_entries[idx] if idx < len(part_entries) else None
        if region and region.get("missing"):
            msg = f"{g['id']} ({label}): color {g['color']} was not found in the generated color mask"
            part["error"] = msg
            errors.append(msg)
        elif entry is None:
            msg = f"{g['id']} ({label}): no image generated for this part"
            part["error"] = msg
            errors.append(msg)
        else:
            try:
                _write_png(entry["raw"], target)
                part["images"] = [str(target)]
            except Exception as e:  # noqa: BLE001
                msg = f"{g['id']} ({label}): {type(e).__name__}: {e}"
                part["error"] = str(e)[:1000]
                errors.append(msg)
        parts.append(part)
    base_result.update({
        "ok": (not errors) and (not cancelled), "cancelled": cancelled,
        "parts": parts, "errors": errors, "mask": mask_result,
        "gemini_url": gemini_url,
        "cost": _cost_for(modes, cancelled),
    })
    return base_result

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Surface split_by_masks: one isolated concept per marked part")
    ap.add_argument("--image", required=True, help="source concept image path")
    ap.add_argument("--marks", default="", help="marks JSON path or inline JSON (default: sidecar next to image)")
    ap.add_argument("--out-dir", default="", help="output directory (default: image directory)")
    ap.add_argument("--style-prompt", default="", help="optional style prompt appended to each part prompt")
    ap.add_argument("--extra-prompt", default="", help="optional extra prompt appended to each part prompt")
    ap.add_argument("--model", default="", help="optional generator model hint (forwarded/stored)")
    ap.add_argument("--options", default="", help="optional JSON object with generator options")
    ap.add_argument("--dry-run", action="store_true", help="build plan/prompts only; no generation or files")
    ap.add_argument("--force", action="store_true", help="overwrite existing <stem>_<slug>_01.png outputs")
    ap.add_argument("--part-ids", default="", help="comma-separated group ids to generate (others stay in legend)")
    ap.add_argument("--timeout-s", type=float, default=None, help="per-part generation timeout in seconds (default 240)")
    ap.add_argument("--mock", action="store_true", help="force Surface mock Banana bridge (free, deterministic)")
    ap.add_argument("--json-out", default="", help="also write the result JSON to this path")
    args = ap.parse_args(argv)
    if args.mock:
        os.environ["SURFACE_BANANA"] = "mock"
    options = None
    if args.options:
        options = json.loads(args.options)
    try:
        result = split_by_masks(
            args.image, marks=(args.marks or None), out_dir=(args.out_dir or None),
            style_prompt=args.style_prompt, extra_prompt=args.extra_prompt,
            model=(args.model or None), options=options,
            dry_run=args.dry_run, force=args.force,
            part_ids=([x.strip() for x in args.part_ids.split(",") if x.strip()] or None),
            timeout_s=args.timeout_s,
        )
    except Exception as e:  # noqa: BLE001
        result = {"ok": False, "tool": TOOL_NAME, "parts": [], "errors": [f"{type(e).__name__}: {e}"]}
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.json_out:
        Path(args.json_out).write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
