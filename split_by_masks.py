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
GO_ON_PROMPT = "go on"
NEXT_PROMPT = "next"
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
        color = g["color"].lower()
        gid = g["id"]
        hit = None
        for p in out:
            if p["color"].lower() == color or p["id"] == gid:
                hit = p
                break
        if hit is None:
            out.append({"id": gid, "color": g["color"], "label": g["label"],
                        "points": [list(pt) for pt in g["points"]]})
        else:
            hit["points"].extend(list(pt) for pt in g["points"])
            if not hit.get("label") and g.get("label"):
                hit["label"] = g["label"]
    return out


def build_part_prompt(image_name: str, groups: list[dict], target: dict,
                      style_prompt: str = "", extra_prompt: str = "") -> str:
    legend = "\n".join(
        f"- {g['color']} = {effective_label(g)}" for g in groups
    )
    target_label = effective_label(target)
    lines = [
        "You are preparing an isolated production concept for one part from the attached reference concept image.",
        f"Source concept image: {image_name}.",
        "The colored dots and rings on the reference mark parts of the concept; one color = one part, and a part can have many markers.",
        "LEGEND (color = part label):",
        legend,
        "I will ask for the required parts one by one in this chat; this first message asks for the first part. Keep the attached reference in mind for the follow-up requests.",
        f"TARGET PART TO EXTRACT: {target['color']} = {target_label}",
        "TASK: Extract ONLY the target part as a single isolated concept asset on a clean, neutral, flat mid-grey background, centered with generous margins.",
        "Preserve the original concept's art style, colors, materials, proportions, silhouette and lighting. Do not include the rest of the character, other parts, environment, scenery or text.",
        "All colored markers and legend annotations on the reference are guides only: DO NOT draw any colored dots, rings, outlines, labels, legend or guide lines in the result.",
        "Return one image that contains only the isolated part.",
    ]
    if style_prompt:
        lines.append("Style prompt: " + str(style_prompt).strip())
    if extra_prompt:
        lines.append("Extra prompt: " + str(extra_prompt).strip())
    return "\n".join(lines)


def build_followup_prompt(groups: list[dict], target: dict,
                          style_prompt: str = "", extra_prompt: str = "") -> str:
    """Follow-up directive for the same new chat: no new image upload, next part only."""
    target_label = effective_label(target)
    legend = "; ".join(f"{g['color']} = {effective_label(g)}" for g in groups)
    lines = [
        "Continue in the same chat using the reference concept image and its color legend that you received in the first message.",
        f"LEGEND (color = part label): {legend}",
        f"NEXT PART TO EXTRACT: {target['color']} = {target_label}",
        "Generate ONLY this next part as a single isolated concept asset on a clean, neutral, flat mid-grey background, centered with generous margins.",
        "Keep exactly the same art style, colors, materials, proportions, silhouette and lighting as the reference concept. Do not include the rest of the character, other parts, environment, scenery or text.",
        "All colored markers and the legend on the reference are guides only: DO NOT draw any colored dots, rings, outlines, labels, legend or guide lines in the result.",
        "Return one image that contains only this isolated part.",
    ]
    if style_prompt:
        lines.append("Style prompt: " + str(style_prompt).strip())
    if extra_prompt:
        lines.append("Extra prompt: " + str(extra_prompt).strip())
    return "\n".join(lines)


def build_mask_prompt(image_name: str, groups: list[dict],
                      targets: list[dict] | None = None,
                      style_prompt: str = "", extra_prompt: str = "") -> str:
    """First request in a new chat: generate the mask and set up the 'next part' order."""
    targets = targets or groups
    legend = "\n".join(f"- {g['color']} = {effective_label(g)}" for g in groups)
    order = "\n".join(
        f"{i}. {g['color']} = {effective_label(g)}" for i, g in enumerate(targets, 1)
    )
    lines = [
        "You are creating a COLORED SEGMENTATION MASK and then extracting the marked parts on request in this chat.",
        f"Source concept image: {image_name}.",
        "The colored dots and rings on the reference are seed points; one color = one part.",
        "LEGEND (color = part label):",
        legend,
        "STEP 1 — COLORED MASK: Produce ONE flat colored mask image aligned exactly with the reference concept. Fill EVERY pixel of each marked part region with that part's legend color. The whole part must be covered, not only the seed dots: for example, if a seed sits on the face, fill the entire head region. Leave the background and unmarked parts solid black (#000000). Use only the exact legend colors. No shading, gradients, texture, outlines, labels, text, marker dots, extra objects or style changes — only flat colored part regions on black. Reply to this first message with the mask image only and wait for my next message.",
        "STEP 2 — PART EXTRACTION ON 'next part': After the mask, I will send the exact message `next part` repeatedly. Each time I send `next part`, extract ONLY the next part in this exact order (one image per message):",
        order,
        "For each `next part`: using the reference concept and the colored mask, extract the ENTIRE region of that part's legend color (not just the marker point and not only a small feature such as the eyes). Generate that single part as an isolated concept asset on a clean, neutral, flat mid-grey background, centered with generous margins.",
        "Keep the original concept's art style, colors, materials, proportions, silhouette and lighting. Do not include other parts, the rest of the character, environment, scenery or text.",
        "DO NOT draw the colored mask colors, marker dots, rings, outlines, labels or legend in the result; they are guides only.",
        "Ignore earlier parts and never repeat a part: on every `next part` always produce the next item in the order above, even if a previous part failed or was rejected. Return one image containing only the isolated part.",
    ]
    if style_prompt:
        lines.append("Style prompt: " + str(style_prompt).strip())
    if extra_prompt:
        lines.append("Extra prompt: " + str(extra_prompt).strip())
    lines.append("Keep these instructions for the whole chat.")
    return "\n".join(lines)


def build_mask_part_prompt(image_name: str, groups: list[dict], target: dict,
                           mask_bbox: list[float] | None = None,
                           style_prompt: str = "", extra_prompt: str = "") -> str:
    """Follow-up directive in the same chat: extract a part using the generated mask."""
    legend = "; ".join(f"{g['color']} = {effective_label(g)}" for g in groups)
    target_label = effective_label(target)
    lines = [
        "Using the reference concept image and the COLORED SEGMENTATION MASK you generated in this same chat, extract ONE part.",
        f"LEGEND (color = part label): {legend}",
        f"TARGET PART TO EXTRACT: {target['color']} = {target_label}",
        "The target part is the ENTIRE region filled with this color in the colored mask (all pixels of that color), not just a marker point and not only a small feature such as the eyes.",
    ]
    if mask_bbox and len(mask_bbox) == 4:
        try:
            x0, y0, x1, y1 = [float(v) for v in mask_bbox]
            lines.append(
                f"The target region in the mask covers approximately x={int(round(x0 * 100))}%–{int(round(x1 * 100))}%, "
                f"y={int(round(y0 * 100))}%–{int(round(y1 * 100))}% of the frame.")
        except (TypeError, ValueError):
            pass
    lines += [
        "TASK: Extract ONLY that target part as a single isolated concept asset on a clean, neutral, flat mid-grey background, centered with generous margins.",
        "Keep the original concept's art style, colors, materials, proportions, silhouette and lighting. Do not include other parts, the rest of the character, environment, scenery or text.",
        "DO NOT draw the colored mask colors, marker dots, rings, outlines, labels or legend in the result; they are guides only.",
        "Return one image containing only this isolated part.",
    ]
    if style_prompt:
        lines.append("Style prompt: " + str(style_prompt).strip())
    if extra_prompt:
        lines.append("Extra prompt: " + str(extra_prompt).strip())
    return "\n".join(lines)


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


def make_overlay_image(img: Image.Image, groups: list[dict], target_id: str | None = None) -> Image.Image:
    """Original concept + colored markers (target emphasized) + legend."""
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
    # Legend box (top-left), with target emphasized.
    font_size = max(12, min(28, int(min(w, h) * 0.022)))
    font = _font(font_size)
    bold = _font(font_size)
    pad = max(8, font_size // 2)
    sw = font_size
    line_h = int(font_size * 1.45)
    rows = []
    for g in groups:
        rows.append((g["color"], effective_label(g), target is not None and g["id"] == target["id"]))
    box_w = min(w - pad * 2, max(int(draw.textlength(f"{c} = {lbl}", font=font)) for c, lbl, _ in rows) + sw + pad * 3) if rows else 0
    box_h = line_h * len(rows) + pad * 2
    if box_w > 0 and box_h < h:
        x0, y0 = pad, pad
        draw.rectangle((x0, y0, x0 + box_w, y0 + box_h), fill=(11, 13, 16, 195),
                       outline=(238, 241, 244, 200), width=max(1, font_size // 12))
        for i, (c, lbl, is_target) in enumerate(rows):
            yy = y0 + pad + i * line_h
            draw.rectangle((x0 + pad, yy + max(1, line_h // 5), x0 + pad + sw, yy + max(1, line_h // 5) + sw),
                           fill=_rgba(c, 255), outline=(255, 255, 255, 220), width=1)
            text = ("* " if is_target else "  ") + f"{c} = {lbl}"
            draw.text((x0 + pad + sw + pad // 2, yy), text, fill=(238, 241, 244, 255), font=bold)
    return Image.alpha_composite(base, overlay).convert("RGB")


def _overlay_data_url(img: Image.Image, groups: list[dict], target_id: str | None = None) -> str:
    out = make_overlay_image(img, groups, target_id)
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


def _decode_data_url(data_url: str) -> bytes:
    if not isinstance(data_url, str) or "," not in data_url:
        raise ValueError("generator returned no image data URL")
    return base64.b64decode(data_url.split(",", 1)[1])


def _generate_with_bridge(prompt: str, overlay_data_url: str | None, timeout_s: float | None = None,
                          new_chat: bool = False, attach: bool = True,
                          cancel_event=None, proc_hook=None,
                          retries: int = 0, validate=None, model: str | None = None,
                          skill: str | None = None) -> dict:
    """Call Surface's Banana bridge (server.banana_edit) without duplicating keys/config."""
    import server  # local repo module; lazy import avoids circular import at server startup
    server.load_dotenv()
    res = server.banana_edit(
        prompt, (overlay_data_url if attach else None), timeout=timeout_s,
        new_chat=new_chat, cancel_event=cancel_event, proc_hook=proc_hook,
        retries=retries, validate=validate, model=model, skill=skill,
    )
    if not res or not res.get("image"):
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


def _generate_color_mask(base_img: Image.Image, image_name: str, groups: list[dict],
                         targets: list[dict],
                         out_path: Path, stem: str, part_timeout: float, force: bool,
                         cancel_event=None, proc_hook=None) -> tuple[dict, str]:
    prompt = MASK_PROMPT
    overlay = _overlay_data_url(base_img, groups, None)
    res = _generate_with_bridge(prompt, overlay, part_timeout, new_chat=True, attach=True,
                                cancel_event=cancel_event, proc_hook=proc_hook,
                                retries=SPLIT_RETRIES, validate="image", model=MODEL_NAME,
                                skill=SKILL_NAME)
    raw = _decode_data_url(res["image"])
    target = next_target(out_path, stem, "mask", EXT, force)
    mimg = _write_png(raw, target)
    info = analyze_colored_mask(mimg, groups, base_img.width, base_img.height)
    mask = {"path": str(target), "width": mimg.width, "height": mimg.height, "prompt": prompt}
    mask.update(info)
    return mask, (res.get("mode") or "")


def split_by_masks(image, marks=None, out_dir=None, style_prompt: str = "",
                   extra_prompt: str = "", model=None, options=None,
                   dry_run: bool = False, force: bool = False,
                   part_ids=None, timeout_s=None, follow_up: bool | None = None,
                   cancel_event=None, proc_hook=None, phase: str = "all",
                   mask_bbox=None, consume: bool = False,
                   consume_reason: str = "", command: str | None = None) -> dict:
    """Generate isolated concept images for marked parts via a colored mask.

    New workflow: one fresh chat generates a flat COLORED SEGMENTATION MASK from
    the marks/points; then each part is extracted in a follow-up directive in the
    SAME chat, guided by the mask region and (when available) its mask bbox.
    A new chat is created once per generation request; a failed part does not
    start another chat.

    phase: "all" (default) = mask + parts, "mask" = mask only, "parts" = parts
           only (follow_up=True expects the mask already generated in the chat;
           follow_up False/None generates a fresh mask in a new chat first).
    mask_bbox: optional normalized [x0,y0,x1,y1] mask region for a single target.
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
    groups = all_groups
    if part_ids:
        wanted = {str(pid) for pid in part_ids}
        groups = [g for g in all_groups if g["id"] in wanted]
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
        "parts": [], "errors": [], "options": options or {}, "model": model,
    }
    if part_ids and not groups:
        base_result.update({"ok": False, "errors": ["no matching part_ids: " + ", ".join(str(x) for x in part_ids)],
                            "cost": {"known": True, "credits": 0, "mode": "none"}})
        return base_result
    if not groups:
        base_result.update({"ok": False, "errors": ["marks has no groups with points"],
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
        for idx, g in enumerate(groups):
            label = effective_label(g)
            slug = slugify(label, fallback=slugify(g["id"], "part") or "part")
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
            prompt = command if command else (GO_ON_PROMPT if idx == 0 else NEXT_PROMPT)
            parts.append({
                "id": g["id"], "label": label, "slug": slug, "color": g["color"],
                "points": [list(pt) for pt in g["points"]], "prompt": prompt, "images": [],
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
    use_existing_chat_mask = (follow_up is True)

    # ---- mask generation (first request in a new chat) -------------------
    if not use_existing_chat_mask or phase == "mask":
        try:
            mask_result, mode = _generate_color_mask(
                base_img, image_path.name, groups, groups, out_path, stem, part_timeout, force,
                cancel_event=cancel_event, proc_hook=proc_hook)
            if mode:
                modes.add(mode)
        except Exception as e:  # noqa: BLE001
            if _cancelled(cancel_event):
                cancelled = True
                errors.append("mask: cancelled")
            else:
                errors.append(f"mask: {type(e).__name__}: {e}")
            base_result.update({"ok": False, "cancelled": cancelled, "parts": [],
                                "errors": errors, "mask": mask_result,
                                "cost": _cost_for(modes, cancelled)})
            return base_result
        coverage = float((mask_result or {}).get("coverage") or 0.0)
        found_any = any(not r.get("missing") for r in ((mask_result or {}).get("parts") or {}).values())
        if coverage < 0.002 or not found_any:
            errors.append("color mask has no recognizable legend colors")
            base_result.update({"ok": False, "cancelled": False, "parts": [], "errors": errors,
                                "mask": mask_result, "cost": _cost_for(modes, False)})
            return base_result
        if phase == "mask":
            base_result.update({"ok": True, "cancelled": False, "parts": [],
                                "errors": [], "mask": mask_result,
                                "cost": _cost_for(modes, False)})
            return base_result

    # ---- parts: follow-up directives in the same chat --------------------
    used_targets = set()
    for idx, g in enumerate(groups):
        if _cancelled(cancel_event):
            cancelled = True
            break
        label = effective_label(g)
        slug = slugify(label, fallback=slugify(g["id"], "part") or "part")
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
        region = None
        if mask_result:
            region = (mask_result.get("parts") or {}).get(g["id"])
        target_bbox = None
        if region and region.get("bbox"):
            target_bbox = region["bbox"]
        elif mask_bbox is not None and len(groups) == 1:
            try:
                vals = [float(v) for v in mask_bbox]
                if len(vals) == 4:
                    target_bbox = vals
            except (TypeError, ValueError):
                target_bbox = None
        cmd = command if command else (GO_ON_PROMPT if idx == 0 else NEXT_PROMPT)
        if target_bbox:
            part_bbox = [int(round(target_bbox[0] * width)), int(round(target_bbox[1] * height)),
                         int(round(target_bbox[2] * width)), int(round(target_bbox[3] * height))]
        else:
            part_bbox = bbox_for_points(g["points"], width, height)
        part = {
            "id": g["id"], "label": label, "slug": slug, "color": g["color"],
            "points": [list(pt) for pt in g["points"]],
            "prompt": cmd, "images": [],
            "bbox": part_bbox,
            "mask_bbox": target_bbox,
            "target": str(target),
        }
        if consume:
            try:
                _generate_with_bridge(cmd, None, part_timeout, new_chat=False, attach=False,
                                      cancel_event=cancel_event, proc_hook=proc_hook,
                                      retries=0, validate=None, model=MODEL_NAME, skill=SKILL_NAME)
            except Exception as e:  # noqa: BLE001
                if _cancelled(cancel_event):
                    cancelled = True
                    part["error"] = "Cancelled"
                    errors.append(f"{g['id']} ({label}): cancelled")
                    parts.append(part)
                    break
                # Even a failed consume attempt advances the chat; report the caller's reason.
                _ = e
            msg = consume_reason or f"{g['id']} ({label}): color {g['color']} was not found in the generated color mask"
            errors.append(msg)
            part["error"] = msg
            part["images"] = []
            parts.append(part)
            continue
        if region and region.get("missing"):
            try:
                _generate_with_bridge(cmd, None, part_timeout, new_chat=False, attach=False,
                                      cancel_event=cancel_event, proc_hook=proc_hook,
                                      retries=0, validate=None, model=MODEL_NAME, skill=SKILL_NAME)
            except Exception:  # noqa: BLE001
                pass
            msg = f"{g['id']} ({label}): color {g['color']} was not found in the generated color mask"
            errors.append(msg)
            part["error"] = msg
            part["images"] = []
            parts.append(part)
            continue
        try:
            res = _generate_with_bridge(cmd, None, part_timeout, new_chat=False, attach=False,
                                        cancel_event=cancel_event, proc_hook=proc_hook,
                                        retries=SPLIT_RETRIES, validate="image", model=MODEL_NAME,
                                        skill=SKILL_NAME)
            raw = _decode_data_url(res["image"])
            _write_png(raw, target)
            part["images"] = [str(target)]
            part["mode"] = res.get("mode") or ""
            if part["mode"]:
                modes.add(part["mode"])
        except Exception as e:  # noqa: BLE001
            if _cancelled(cancel_event):
                cancelled = True
                part["error"] = "Cancelled"
                part["images"] = []
                errors.append(f"{g['id']} ({label}): cancelled")
                parts.append(part)
                break
            msg = f"{g['id']} ({label}): {type(e).__name__}: {e}"
            errors.append(msg)
            part["error"] = str(e)[:1000]
            part["images"] = []
            parts.append(part)
            continue
        parts.append(part)
    base_result.update({
        "ok": (not errors) and (not cancelled), "cancelled": cancelled,
        "parts": parts, "errors": errors, "mask": mask_result,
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
