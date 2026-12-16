#!/usr/bin/env python3
"""Standalone check for surface_marks + split_by_masks (Python API, CLI, mock bridge)."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from PIL import Image, ImageDraw  # noqa: E402

import split_by_masks  # noqa: E402
import surface_marks  # noqa: E402
import server as surface_server  # noqa: E402
import banana_worker  # noqa: E402

PASS = 0
FAIL: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS
    if cond:
        PASS += 1
        print("ok   " + name)
    else:
        FAIL.append(name + (": " + detail if detail else ""))
        print("FAIL " + name + (" — " + detail if detail else ""))


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="surface_split_check_"))
    old_env = os.environ.get("SURFACE_BANANA")
    try:
        img = Image.new("RGB", (512, 512), (40, 50, 70))
        d = ImageDraw.Draw(img)
        d.ellipse((170, 50, 340, 220), fill=(210, 170, 120))
        d.rectangle((140, 230, 370, 440), fill=(90, 110, 160))
        image = tmp / "concept.png"
        img.save(image)

        raw_marks = {
            "version": 1, "image": "concept.png", "width": 512, "height": 512,
            "groups": [
                {"id": "g1", "color": "#39ff14", "label": "head",
                 "points": [[0.5, 0.265], [0.51, 0.3]]},
                {"id": "g2", "color": "#00e5ff", "label": "Павел",
                 "points": [[0.5, 0.64]]},
                {"id": "g3", "color": "#ff4dd8", "label": "",
                 "points": [[0.2, 0.2]]},
                {"id": "g4", "color": "#39ff14", "label": "extra-same-colour",
                 "points": [[0.49, 0.28]]},
            ],
        }
        marks_path = tmp / "concept.marks.json"
        marks_path.write_text(json.dumps(raw_marks, ensure_ascii=False), encoding="utf-8")

        # canonical / grouping
        doc = surface_marks.validate_marks(raw_marks)
        check("marks: canonical version + dimensions", doc["version"] == 1 and doc["width"] == 512 and doc["height"] == 512)
        merged = split_by_masks.merged_groups(doc)
        head = next(g for g in merged if g["label"] == "head")
        check("marks: points grouped by colour (one colour = one part)", len(merged) == 3 and len(head["points"]) == 3,
              f"groups={len(merged)} head_points={len(head['points'])}")
        check("marks: slugify Cyrillic + ASCII rules", surface_marks.slugify("Павел") == "pavel" and surface_marks.slugify("Left Pauldron!") == "left_pauldron")

        # sidecar
        sidecar = surface_marks.save_marks_sidecar(image, raw_marks)
        check("sidecar: written as <stem>.marks.json next to image", sidecar.name == "concept.marks.json" and sidecar.exists())
        loaded = surface_marks.load_marks_sidecar(image)
        check("sidecar: loads canonical marks", loaded is not None and len(loaded["groups"]) == 4)
        bom_path = tmp / "bom.marks.json"
        bom_path.write_text(json.dumps(raw_marks, ensure_ascii=False), encoding="utf-8-sig")
        check("sidecar: loader tolerates UTF-8 BOM", len(surface_marks.load_marks(bom_path)["groups"]) == 4)

        # dry run
        dry_dir = tmp / "dry_parts"
        dry = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=dry_dir, dry_run=True,
                                           style_prompt="dark fantasy", extra_prompt="no base")
        check("dry_run: ok with 3 parts (duplicate colour merged)", dry["ok"] and len(dry["parts"]) == 3 and not dry["errors"],
              json.dumps(dry["errors"]))
        check("dry_run: writes no output directory/files", not dry_dir.exists())
        labels = [p["label"] for p in dry["parts"]]
        check("labels: empty label falls back to colour", labels == ["head", "Павел", "#ff4dd8"], str(labels))
        targets = [Path(p["target"]).name for p in dry["parts"]]
        check("dry_run: deterministic target names",
              targets == ["concept_head_01.png", "concept_pavel_01.png", "concept_ff4dd8_01.png"], str(targets))
        check("dry_run: setup prompt with ordered parts + simple 'next part' follow-ups",
              dry["mask_prompt"].startswith("You are creating a COLORED SEGMENTATION MASK") and
              "STEP 2 — PART EXTRACTION ON 'next part'" in dry["mask_prompt"] and
              "1. #39ff14 = head" in dry["mask_prompt"] and
              "2. #00e5ff = Павел" in dry["mask_prompt"] and
              all(p["prompt"] == "next part" for p in dry["parts"]) and
              all(p["images"] == [] and len(p["bbox"]) == 4 for p in dry["parts"]))
        mp = dry["mask_prompt"]
        check("prompt: setup legend/order/no-marker/style/extra, follow-ups are just 'next part'",
              "LEGEND (color = part label):" in mp and "- #39ff14 = head" in mp and
              "- #00e5ff = Павел" in mp and "1. #39ff14 = head" in mp and
              "DO NOT draw" in mp and "next part" in mp and
              "Style prompt: dark fantasy" in mp and "Extra prompt: no base" in mp and
              all(p["prompt"] == "next part" for p in dry["parts"]))
        check("prompt: mask prompt lists the full legend and covers the whole part, not just dots",
              "COLORED SEGMENTATION MASK" in dry["mask_prompt"] and "#39ff14 = head" in dry["mask_prompt"] and
              "The whole part must be covered" in dry["mask_prompt"])
        check("dry_run: cost known 0 credits (dry_run)", dry["cost"]["known"] is True and dry["cost"]["credits"] == 0 and dry["cost"]["mode"] == "dry_run")

        # overlay reference
        overlay_url = split_by_masks._overlay_data_url(img, merged, "g1")
        overlay_bytes = base64.b64decode(overlay_url.split(",", 1)[1])
        oimg = Image.open(io.BytesIO(overlay_bytes))
        check("overlay: reference image is a PNG data URL with markers/legend",
              overlay_url.startswith("data:image/png;base64,") and oimg.size == (512, 512) and
              overlay_bytes != image.read_bytes())

        # mock generation
        os.environ["SURFACE_BANANA"] = "mock"
        out = tmp / "parts"
        gen = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=out, style_prompt="style", extra_prompt="extra")
        check("generate: ok and 3 images", gen["ok"] and len(gen["errors"]) == 0 and
              all(len(p["images"]) == 1 for p in gen["parts"]), json.dumps(gen["errors"]))
        files = [Path(p["images"][0]) for p in gen["parts"]]
        check("generate: output files exist as PNG", all(f.exists() and f.suffix == ".png" for f in files) and
              all(Image.open(f).size[0] > 0 for f in files), str([f.name for f in files]))
        check("generate: names follow <stem>_<slug>_01.png", [f.name for f in files] ==
              ["concept_head_01.png", "concept_pavel_01.png", "concept_ff4dd8_01.png"], str([f.name for f in files]))
        check("generate: mock cost known 0 credits", gen["cost"]["known"] is True and gen["cost"]["credits"] == 0 and gen["cost"]["mode"] == "mock")
        check("generate: metadata has points/bbox/images/target",
              all(p["points"] and p["bbox"] and p["target"] == p["images"][0] for p in gen["parts"]))

        # multi-turn directives: one fresh chat + reference upload, then text-only next-part prompts
        calls = []
        orig_spy = split_by_masks._generate_with_bridge
        def bridge_spy(prompt, overlay, timeout_s=None, **kwargs):
            calls.append({"prompt": prompt, "has_overlay": overlay is not None,
                          "new_chat": kwargs.get("new_chat"), "attach": kwargs.get("attach"),
                          "retries": kwargs.get("retries"), "validate": kwargs.get("validate"),
                          "model": kwargs.get("model")})
            return orig_spy(prompt, overlay, timeout_s, **kwargs)
        split_by_masks._generate_with_bridge = bridge_spy
        try:
            mt = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=tmp / "multi")
        finally:
            split_by_masks._generate_with_bridge = orig_spy
        check("multi-turn: first message opens a fresh chat, uploads the reference once, asks for mask + ordered parts",
              mt["ok"] and mt.get("mask") and Path(mt["mask"]["path"]).exists() and len(calls) == 4 and
              calls[0]["new_chat"] is True and calls[0]["attach"] is True and
              calls[0]["has_overlay"] is True and calls[0]["prompt"].startswith("You are creating a COLORED SEGMENTATION MASK") and
              "1. #39ff14 = head" in calls[0]["prompt"] and "3. #ff4dd8 = #ff4dd8" in calls[0]["prompt"],
              str([(c["new_chat"], c["attach"], c["prompt"][:32]) for c in calls]))
        check("multi-turn: all parts are plain 'next part' follow-ups in the same chat",
              all(c["new_chat"] is False and c["attach"] is False and c["has_overlay"] is False and
                  c["prompt"] == "next part" for c in calls[1:]),
              str([(c["new_chat"], c["attach"], c["prompt"][:40]) for c in calls[1:]]))
        check("retry/model policy: mask and every part request use model Neon + 3 retry-icon retries + image check",
              all(c["retries"] == 3 and c["validate"] == "image" and c["model"] == "Neon" for c in calls), str(calls))

        # explicit mask phase + mask-guided follow-up (used by the Surface UI per-part loop)
        mask_only = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=tmp / "mask_phase", phase="mask")
        mask_files = sorted(p.name for p in (tmp / "mask_phase").glob("*.png")) if (tmp / "mask_phase").exists() else []
        check("mask phase: writes only the color mask and reports regions per group",
              mask_only["ok"] and mask_only["mask"] and Path(mask_only["mask"]["path"]).exists() and
              mask_only["parts"] == [] and mask_files == ["concept_mask_01.png"] and
              all(not r["missing"] and r["bbox"] for r in mask_only["mask"]["parts"].values()),
              json.dumps({"files": mask_files, "mask": mask_only.get("mask")}))
        follow_calls = []
        orig_follow = split_by_masks._generate_with_bridge
        def follow_spy(prompt, overlay, timeout_s=None, **kwargs):
            follow_calls.append({"prompt": prompt, "has_overlay": overlay is not None,
                                 "new_chat": kwargs.get("new_chat"), "attach": kwargs.get("attach")})
            return orig_follow(prompt, overlay, timeout_s, **kwargs)
        split_by_masks._generate_with_bridge = follow_spy
        try:
            follow = split_by_masks.split_by_masks(
                image, marks=marks_path, out_dir=tmp / "mask_phase", phase="parts", follow_up=True,
                part_ids=["g2"], mask_bbox=mask_only["mask"]["parts"]["g2"]["bbox"])
        finally:
            split_by_masks._generate_with_bridge = orig_follow
        check("parts phase: sends the exact 'next part' follow-up with retries in the same chat",
              follow["ok"] and len(follow_calls) == 1 and follow_calls[0]["new_chat"] is False and
              follow_calls[0]["attach"] is False and follow_calls[0]["has_overlay"] is False and
              follow_calls[0]["prompt"] == "next part", str(follow_calls[0]["prompt"][:400]))
        consume_calls = []
        orig_consume = split_by_masks._generate_with_bridge
        def consume_spy(prompt, overlay, timeout_s=None, **kwargs):
            consume_calls.append({"prompt": prompt, "has_overlay": overlay is not None, **kwargs})
            return orig_consume(prompt, overlay, timeout_s, **kwargs)
        split_by_masks._generate_with_bridge = consume_spy
        try:
            consumed = split_by_masks.split_by_masks(
                image, marks=marks_path, out_dir=tmp / "mask_phase", phase="parts", follow_up=True,
                part_ids=["g2"], consume=True, consume_reason="Color #00e5ff was not found in the mask")
        finally:
            split_by_masks._generate_with_bridge = orig_consume
        check("consume: still sends one 'next part' to keep the chat order, marks the part error and stores no image",
              len(consume_calls) == 1 and consume_calls[0]["prompt"] == "next part" and
              consume_calls[0]["new_chat"] is False and consume_calls[0]["retries"] == 0 and
              consume_calls[0]["model"] == "Neon" and
              consumed["ok"] is False and consumed["parts"][0]["images"] == [] and
              "not found in the mask" in consumed["parts"][0]["error"], json.dumps(consumed.get("parts")))

        # collision handling (no overwrite without force)
        hashes = {f.name: sha(f) for f in files}
        again = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=out, dry_run=True)
        names2 = [Path(p["target"]).name for p in again["parts"]]
        check("collision: dry_run plans next free _NN without touching existing",
              names2 == ["concept_head_02.png", "concept_pavel_02.png", "concept_ff4dd8_02.png"] and
              all(sha(out / n) == h for n, h in hashes.items()), str(names2))
        gen2 = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=out)
        names2b = [Path(p["images"][0]).name for p in gen2["parts"]]
        check("collision: real run writes _02 and preserves _01", names2b ==
              ["concept_head_02.png", "concept_pavel_02.png", "concept_ff4dd8_02.png"] and
              all(sha(out / n) == h for n, h in hashes.items()), str(names2b))

        # force overwrites _01
        (out / "concept_head_01.png").write_text("SENTINEL", encoding="utf-8")
        forced = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=out, force=True)
        forced_names = [Path(p["target"]).name for p in forced["parts"]]
        check("force: explicit force targets _01 and overwrites sentinel",
              forced_names == ["concept_head_01.png", "concept_pavel_01.png", "concept_ff4dd8_01.png"] and
              Image.open(out / "concept_head_01.png").size == Image.open(out / "concept_pavel_01.png").size and
              (out / "concept_head_01.png").read_bytes() != b"SENTINEL", str(forced_names))

        # partial failure keeps successful parts
        orig = split_by_masks._generate_with_bridge
        flaky_state = {"parts": 0}
        def flaky(prompt, overlay, timeout_s=None, **kwargs):
            if prompt == "next part":
                flaky_state["parts"] += 1
                if flaky_state["parts"] == 2:
                    raise RuntimeError("simulated generator failure")
            return orig(prompt, overlay, timeout_s, **kwargs)
        split_by_masks._generate_with_bridge = flaky
        try:
            partial = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=tmp / "partial")
        finally:
            split_by_masks._generate_with_bridge = orig
        p_head = partial["parts"][0]
        p_bad = partial["parts"][1]
        p_other = partial["parts"][2]
        check("partial failure: one part error does not lose other results",
              partial["ok"] is False and len(partial["errors"]) == 1 and len(p_head["images"]) == 1 and
              p_bad["images"] == [] and "simulated generator failure" in p_bad["error"] and len(p_other["images"]) == 1,
              json.dumps(partial["errors"]))
        check("partial failure: queue continues with the next 'next part' after a failed part",
              flaky_state["parts"] == 3, str(flaky_state))

        # empty marks
        empty = split_by_masks.split_by_masks(image, marks={"version": 1, "groups": []}, dry_run=True)
        check("empty marks: structured error", empty["ok"] is False and empty["parts"] == [] and empty["errors"])

        # single-part mode (UI sends one part per request) + per-part timeout
        one_dry = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=tmp / "one", dry_run=True,
                                               part_ids=["g2"], timeout_s=60)
        p_one = one_dry["parts"][0] if one_dry.get("parts") else {}
        check("part_ids: dry_run returns only the selected part, legend keeps all",
              one_dry["ok"] and len(one_dry["parts"]) == 1 and p_one.get("label") == "Павел" and
              "#39ff14 = head" in one_dry.get("mask_prompt", "") and "#00e5ff = Павел" in one_dry.get("mask_prompt", "") and
              "1. #00e5ff = Павел" in one_dry.get("mask_prompt", "") and p_one.get("prompt") == "next part" and
              one_dry["part_timeout_s"] == 60.0)
        one_gen = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=tmp / "one",
                                                part_ids=["g2"], timeout_s=60)
        one_files = sorted(p.name for p in (tmp / "one").glob("*.png")) if (tmp / "one").exists() else []
        check("part_ids: generation writes only the selected part",
              one_gen["ok"] and len(one_gen["parts"]) == 1 and
              one_files == ["concept_mask_01.png", "concept_pavel_01.png"], str(one_files))
        bad_ids = split_by_masks.split_by_masks(image, marks=marks_path, dry_run=True, part_ids=["nope"])
        check("part_ids: unknown id -> structured error", bad_ids["ok"] is False and bad_ids["parts"] == [] and bad_ids["errors"])

        captured = {}
        orig_timeout = split_by_masks._generate_with_bridge
        def capture_timeout(prompt, overlay, timeout_s=None, **kwargs):
            captured["timeout_s"] = timeout_s
            return orig_timeout(prompt, overlay, timeout_s, **kwargs)
        split_by_masks._generate_with_bridge = capture_timeout
        try:
            timed = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=tmp / "timed",
                                                  part_ids=["g2"], timeout_s=77)
        finally:
            split_by_masks._generate_with_bridge = orig_timeout
        check("timeout: per-part timeout is forwarded to the bridge",
              timed["ok"] and captured.get("timeout_s") == 77.0 and timed.get("part_timeout_s") == 77.0,
              str(captured))

        # working cancellation: event stops the loop before any next part
        cancel_dir = tmp / "cancel_parts"
        pre = threading.Event(); pre.set()
        pre_cancel = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=cancel_dir, cancel_event=pre)
        check("cancel: pre-set event stops before the first part",
              pre_cancel["cancelled"] is True and pre_cancel["ok"] is False and pre_cancel["parts"] == [] and
              not cancel_dir.exists())
        ev = threading.Event()
        cancelled_calls = []
        orig_cancel = split_by_masks._generate_with_bridge
        def cancel_first(prompt, overlay, timeout_s=None, **kwargs):
            if prompt.startswith("You are creating a COLORED SEGMENTATION MASK"):
                return orig_cancel(prompt, overlay, timeout_s, **kwargs)
            cancelled_calls.append(1)
            ev.set()
            raise RuntimeError("Generation cancelled")
        split_by_masks._generate_with_bridge = cancel_first
        try:
            mid_cancel = split_by_masks.split_by_masks(image, marks=marks_path, out_dir=cancel_dir, cancel_event=ev)
        finally:
            split_by_masks._generate_with_bridge = orig_cancel
        check("cancel: mid-run cancellation stops after the killed part, no next prompts",
              mid_cancel["cancelled"] is True and mid_cancel["ok"] is False and len(cancelled_calls) == 1 and
              len(mid_cancel["parts"]) == 1 and mid_cancel["parts"][0].get("error") == "Cancelled" and
              not any(p for p in cancel_dir.glob("*.png") if "_mask_" not in p.name),
              json.dumps({k: mid_cancel.get(k) for k in ("cancelled", "ok", "errors")}))
        proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        entry = surface_server._split_cancel_register("test-cancel-task")
        with surface_server.SPLIT_CANCELS_LOCK:
            entry["proc"] = proc
        try:
            kill_res = surface_server._split_cancel("test-cancel-task")
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        finally:
            surface_server._split_cancel_unregister("test-cancel-task", entry)
        check("cancel endpoint core: kills the active worker process and sets its event",
              kill_res.get("cancelled") is True and entry["event"].is_set() and proc.poll() is not None,
              json.dumps(kill_res))

        # Playwright Node selection: a broken bundled driver node must be bypassed.
        os.environ.pop("PLAYWRIGHT_NODEJS_PATH", None)
        picked_node = banana_worker.ensure_playwright_node(ROOT.parent / "assetforge")
        check("playwright node: picks a Node that can actually mkdtemp",
              bool(picked_node) and Path(picked_node).exists() and banana_worker._node_usable(picked_node) and
              os.environ.get("PLAYWRIGHT_NODEJS_PATH") == picked_node, str(picked_node))

        # default marks = sidecar next to image
        auto = split_by_masks.split_by_masks(image, marks=None, out_dir=tmp / "auto", dry_run=True)
        check("default marks: loads <image_stem>.marks.json sidecar", auto["ok"] and len(auto["parts"]) == 3)

        # CLI (mock)
        cli_out = tmp / "cli_parts"
        proc = subprocess.run(
            [sys.executable, str(ROOT / "split_by_masks.py"), "--image", str(image),
             "--marks", str(marks_path), "--out-dir", str(cli_out), "--mock"],
            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace", env=os.environ,
        )
        cli_data = json.loads(proc.stdout) if proc.stdout.strip().startswith("{") else {}
        check("CLI: --mock exit 0 and JSON result with images",
              proc.returncode == 0 and cli_data.get("ok") is True and len(cli_data.get("parts", [])) == 3 and
              all(Path(p["images"][0]).exists() for p in cli_data.get("parts", [])),
              f"rc={proc.returncode} stdout={proc.stdout[:200]} stderr={proc.stderr[:200]}")
        proc2 = subprocess.run(
            [sys.executable, str(ROOT / "split_by_masks.py"), "--image", str(image),
             "--marks", str(marks_path), "--dry-run", "--json-out", str(tmp / "cli_dry.json")],
            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        check("CLI: --dry-run exit 0, no generation, json-out written",
              proc2.returncode == 0 and (tmp / "cli_dry.json").exists() and
              json.loads((tmp / "cli_dry.json").read_text(encoding="utf-8"))["dry_run"] is True,
              f"rc={proc2.returncode} stderr={proc2.stderr[:200]}")

        # invalid marks file
        bad = tmp / "bad.marks.json"
        bad.write_text("{not json", encoding="utf-8")
        proc3 = subprocess.run(
            [sys.executable, str(ROOT / "split_by_masks.py"), "--image", str(image), "--marks", str(bad), "--dry-run"],
            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        bad_data = json.loads(proc3.stdout) if proc3.stdout.strip().startswith("{") else {}
        check("CLI: malformed marks -> exit 1 with structured error", proc3.returncode == 1 and bad_data.get("ok") is False and bad_data.get("errors"))
    finally:
        if old_env is None:
            os.environ.pop("SURFACE_BANANA", None)
        else:
            os.environ["SURFACE_BANANA"] = old_env
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{PASS} passed, {len(FAIL)} failed")
    for f in FAIL:
        print(" - " + f)
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(main())
