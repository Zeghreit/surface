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


def make_overlay_image(img: Image.Image, groups: list[dict], target_id: str) -> Image.Image:
    """Original concept + colored markers (target emphasized) + legend."""
    base = img.convert("RGBA")
    w, h = base.size
    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    radius = max(4, int(round(min(w, h) * 0.012)))
    target = next((g for g in groups if g["id"] == target_id), None)
    for g in groups:
        color = _rgba(g["color"], 235)
        is_target = (target is not None and g["id"] == target["id"])
        r = radius * 2 if is_target else radius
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


def _overlay_data_url(img: Image.Image, groups: list[dict], target_id: str) -> str:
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


def _generate_with_bridge(prompt: str, overlay_data_url: str, timeout_s: float | None = None) -> dict:
    """Call Surface's Banana bridge (server.banana_edit) without duplicating keys/config."""
    import server  # local repo module; lazy import avoids circular import at server startup
    server.load_dotenv()
    res = server.banana_edit(prompt, overlay_data_url, timeout=timeout_s)
    if not res or not res.get("image"):
        raise RuntimeError("Banana bridge returned no image")
    return res


# ------------------------------------------------------------------- public ---

def split_by_masks(image, marks=None, out_dir=None, style_prompt: str = "",
                   extra_prompt: str = "", model=None, options=None,
                   dry_run: bool = False, force: bool = False,
                   part_ids=None, timeout_s=None) -> dict:
    """Generate one isolated concept image per marks group.

    image: path to the source concept image.
    marks: canonical marks dict, path to marks JSON/sidecar, or None to load
           <image_stem>.marks.json next to the image.
    out_dir: output directory; default is the image's directory.
    dry_run: only build the plan (prompts, bbox, planned targets); no generation/files.
    force: allow overwriting <stem>_<slug>_01.png; otherwise next free _NN is used.
    part_ids: optional list of group ids to generate (others stay in the prompt legend).
    timeout_s: per-part generation timeout (default env SURFACE_SPLIT_PART_TIMEOUT_S or 240 s).
    Returns {"ok", "tool", "image", "out_dir", "dry_run", "parts", "errors", "cost", ...}.
    """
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
    base_result = {
        "ok": True, "tool": TOOL_NAME, "version": VERSION,
        "image": str(image_path), "out_dir": str(out_path),
        "dry_run": bool(dry_run), "force": bool(force),
        "part_timeout_s": part_timeout,
        "parts": [], "errors": [], "options": options or {}, "model": model,
    }
    if not groups:
        base_result.update({"ok": False, "errors": ["marks has no groups with points"],
                            "cost": {"known": True, "credits": 0, "mode": "none"}})
        return base_result
    if part_ids and not groups:
        base_result.update({"ok": False, "errors": ["no matching part_ids: " + ", ".join(str(x) for x in part_ids)],
                            "cost": {"known": True, "credits": 0, "mode": "none"}})
        return base_result
    if not dry_run:
        out_path.mkdir(parents=True, exist_ok=True)
    with Image.open(image_path) as im:
        im.load()
        width, height = im.size
        base_img = im.convert("RGB")
    parts = []
    errors = []
    modes: set[str] = set()
    used_targets: set[str] = set()
    stem = image_path.stem
    for g in groups:
        label = effective_label(g)
        slug = slugify(label, fallback=slugify(g["id"], "part") or "part")
        prompt = build_part_prompt(image_path.name, all_groups, g, style_prompt, extra_prompt)
        target = next_target(out_path, stem, slug, EXT, force)
        if str(target) in used_targets:
            # force must never make two parts of the same run overwrite each other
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
        part = {
            "id": g["id"], "label": label, "slug": slug, "color": g["color"],
            "points": [list(pt) for pt in g["points"]],
            "prompt": prompt, "images": [], "bbox": bbox_for_points(g["points"], width, height),
            "target": str(target),
        }
        if dry_run:
            parts.append(part)
            continue
        try:
            overlay = _overlay_data_url(base_img, all_groups, g["id"])
            gen = _generate_with_bridge(prompt, overlay, part_timeout)
            raw = _decode_data_url(gen["image"])
            out_img = Image.open(io.BytesIO(raw))
            out_img.load()
            if out_img.mode not in ("RGB", "RGBA"):
                out_img = out_img.convert("RGBA")
            tmp_target = target.with_name(target.name + ".tmp")
            try:
                out_img.save(tmp_target, format="PNG")
                os.replace(tmp_target, target)
            finally:
                try:
                    if tmp_target.exists():
                        tmp_target.unlink()
                except Exception:
                    pass
            part["images"] = [str(target)]
            part["mode"] = gen.get("mode") or ""
            if part["mode"]:
                modes.add(part["mode"])
        except Exception as e:  # one part failure must not lose the others
            msg = f"{g['id']} ({label}): {type(e).__name__}: {e}"
            errors.append(msg)
            part["error"] = str(e)[:1000]
            part["images"] = []
        parts.append(part)
    if dry_run:
        cost = {"known": True, "credits": 0, "mode": "dry_run", "note": "dry run: no generation"}
    elif modes and modes <= {"mock"}:
        cost = {"known": True, "credits": 0, "mode": "mock", "note": "mock bridge: no credits"}
    else:
        cost = {
            "known": False, "credits": None,
            "mode": ",".join(sorted(modes)) if modes else "unknown",
            "note": "Gemini Nano Banana via Surface bridge; billing depends on bridge mode (Gemini web subscription or API key).",
        }
    base_result.update({"ok": not errors, "parts": parts, "errors": errors, "cost": cost})
    return base_result


# ---------------------------------------------------------------------- CLI ---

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
