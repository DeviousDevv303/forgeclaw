"""Temporary CPU feasibility benchmark for open video generation models.

Scratch measurement only: not used by ForgeClaw's runtime, the image generator, or any
production workflow. Run by .github/workflows/cpu-video-benchmark.yml.

Measures, per candidate, as separate phases so download cost never hides in inference time:
  download   - wall time + bytes fetched from the Hugging Face Hub (exact revision SHA recorded)
  load       - wall time to construct the pipeline from local files
  generate   - wall time per clip, per-step timings, seconds per output frame
plus peak process RSS (sampled every 0.2 s, children included) and peak system RAM/swap per
phase. result.json is rewritten after every phase, so a run killed mid-way (OOM, timeout)
still leaves evidence of how far it got. progress.jsonl is appended at every denoising step.

Candidates:
  animatediff-lightning  ByteDance/AnimateDiff-Lightning 4-step motion adapter on
                         emilianJR/epiCRealism (the base the model card's own example uses),
                         16 frames 512x512, guidance 1.0, Euler trailing/linear (card settings).
  wan21-1.3b             Wan-AI/Wan2.1-T2V-1.3B-Diffusers, 17 frames 320x192, 50 steps,
                         guidance 5.0. The UMT5 text encoder (~11 GB bf16) cannot share a 16 GB
                         runner with the denoiser, so it is loaded, used once, and freed before
                         the transformer loads. Its load and encode times are reported apart.
"""

from __future__ import annotations

import gc
import json
import os
import platform
import shutil
import sys
import threading
import time
import traceback
from datetime import datetime, timezone
from importlib import metadata
from pathlib import Path

import psutil

CANDIDATE = os.environ["CANDIDATE"]
OUT = Path(os.environ.get("BENCH_OUT", "benchmark-output")) / CANDIDATE
OUT.mkdir(parents=True, exist_ok=True)
SEED = 20261206
# Exit cleanly before the kernel OOM killer takes down the whole runner (run 47597068926:
# exit 137 + runner shutdown, so even the always() artifact upload never ran).
GUARD_BYTES = int(float(os.environ.get("MEMORY_GUARD_GIB", "0.5")) * 2**30)


def memory_guard_trip(vm, sw) -> None:
    RESULT["failure"] = {
        "phase": RESULT.get("current_phase"),
        "error_type": "MemoryGuard",
        "error": (f"RAM available {vm.available / 2**30:.2f} GiB and swap free {sw.free / 2**30:.2f} GiB "
                  f"both below {GUARD_BYTES / 2**30:.2f} GiB; aborted before the OOM killer"),
    }
    RESULT["finished_utc"] = now_utc()
    try:
        RESULT["summary"]["peak_rss_gib_overall"] = round(MEM.global_peak_rss / 2**30, 2)
        write_result()
        log_progress({"event": "memory_guard_abort", **RESULT["failure"]})
    finally:
        os._exit(3)


# ---------------------------------------------------------------- memory sampling
class MemorySampler:
    """Background sampler: peak RSS (process tree) and peak system used RAM / swap."""

    def __init__(self) -> None:
        self.proc = psutil.Process()
        self.lock = threading.Lock()
        self._reset_values()
        self.global_peak_rss = 0
        self._stop = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def _reset_values(self) -> None:
        self.peak_rss = 0
        self.peak_sys_used = 0
        self.peak_swap_used = 0
        self.min_available = None

    def _rss_tree(self) -> int:
        total = self.proc.memory_info().rss
        for child in self.proc.children(recursive=True):
            try:
                total += child.memory_info().rss
            except psutil.Error:
                pass
        return total

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                rss = self._rss_tree()
                vm = psutil.virtual_memory()
                sw = psutil.swap_memory()
                with self.lock:
                    self.peak_rss = max(self.peak_rss, rss)
                    self.global_peak_rss = max(self.global_peak_rss, rss)
                    self.peak_sys_used = max(self.peak_sys_used, vm.total - vm.available)
                    self.peak_swap_used = max(self.peak_swap_used, sw.used)
                    if self.min_available is None or vm.available < self.min_available:
                        self.min_available = vm.available
                if vm.available < GUARD_BYTES and sw.free < GUARD_BYTES:
                    memory_guard_trip(vm, sw)
            except psutil.Error:
                pass
            time.sleep(0.2)

    def phase_start(self) -> None:
        with self.lock:
            self._reset_values()

    def phase_peaks(self) -> dict:
        with self.lock:
            return {
                "peak_rss_bytes": self.peak_rss,
                "peak_rss_gib": round(self.peak_rss / 2**30, 2),
                "peak_system_used_gib": round(self.peak_sys_used / 2**30, 2),
                "peak_swap_used_gib": round(self.peak_swap_used / 2**30, 2),
                "min_available_gib": None
                if self.min_available is None
                else round(self.min_available / 2**30, 2),
            }

    def stop(self) -> None:
        self._stop.set()


MEM = MemorySampler()


# ---------------------------------------------------------------- result journal
def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def pkg_version(name: str) -> str | None:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return None


def cpu_model() -> str:
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or "unknown"


RESULT: dict = {
    "candidate": CANDIDATE,
    "started_utc": now_utc(),
    "completed": False,
    "failure": None,
    "runner": {
        "cpu_model": cpu_model(),
        "logical_cpus": psutil.cpu_count(logical=True),
        "physical_cpus": psutil.cpu_count(logical=False),
        "ram_total_gib": round(psutil.virtual_memory().total / 2**30, 2),
        "swap_total_gib": round(psutil.swap_memory().total / 2**30, 2),
        "disk_free_gib_at_start": round(shutil.disk_usage("/").free / 2**30, 1),
        "platform": platform.platform(),
        "python": sys.version.split()[0],
    },
    "versions": {
        name: pkg_version(name)
        for name in (
            "torch",
            "diffusers",
            "transformers",
            "accelerate",
            "huggingface_hub",
            "safetensors",
            "numpy",
            "Pillow",
            "imageio",
            "imageio-ffmpeg",
            "ftfy",
            "psutil",
        )
    },
    "models": [],
    "config": {},
    "phases": {},
    "summary": {},
}


def write_result() -> None:
    RESULT["updated_utc"] = now_utc()
    (OUT / "result.json").write_text(json.dumps(RESULT, indent=2))


def log_progress(event: dict) -> None:
    event = {"t_utc": now_utc(), **event}
    with (OUT / "progress.jsonl").open("a") as fh:
        fh.write(json.dumps(event) + "\n")
    print("PROGRESS", json.dumps(event), flush=True)


class Phase:
    """Times a phase, records its memory peaks, and journals the result immediately."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.extra: dict = {}

    def __enter__(self) -> "Phase":
        gc.collect()
        MEM.phase_start()
        RESULT["current_phase"] = self.name
        write_result()
        log_progress({"phase": self.name, "event": "start"})
        self.t0 = time.perf_counter()
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        seconds = time.perf_counter() - self.t0
        record = {"seconds": round(seconds, 2), "ok": exc is None, **MEM.phase_peaks(), **self.extra}
        RESULT["phases"][self.name] = record
        if exc is not None:
            RESULT["failure"] = {
                "phase": self.name,
                "error_type": exc_type.__name__,
                "error": str(exc)[:2000],
                "traceback": "".join(traceback.format_exception(exc_type, exc, tb))[-6000:],
            }
        log_progress({"phase": self.name, "event": "end", **record})
        write_result()
        return False


# ---------------------------------------------------------------- hub helpers
def dir_bytes(path: Path) -> int:
    total = 0
    for p in path.rglob("*"):
        try:
            if p.is_file() and not p.is_symlink():
                total += p.stat().st_size
            elif p.is_symlink() and p.resolve().is_file():
                total += p.resolve().stat().st_size
        except OSError:
            pass
    return total


def resolve_revision(repo: str) -> str:
    from huggingface_hub import HfApi

    override = os.environ.get("REVISION_" + repo.replace("/", "__").replace("-", "_").replace(".", "_"))
    if override:
        return override
    return HfApi().model_info(repo).sha


def record_model(repo: str, revision: str, role: str, files=None, license_tag=None) -> None:
    RESULT["models"].append(
        {"repo": repo, "revision_sha": revision, "role": role, "files": files, "license_tag": license_tag}
    )


def license_of(repo: str, revision: str) -> str | None:
    try:
        from huggingface_hub import HfApi

        info = HfApi().model_info(repo, revision=revision)
        card = getattr(info, "card_data", None) or getattr(info, "cardData", None)
        if card is None:
            return None
        return card.get("license") if hasattr(card, "get") else getattr(card, "license", None)
    except Exception as exc:  # evidence only; never fail the benchmark on this
        return f"unknown ({type(exc).__name__})"


# ---------------------------------------------------------------- output
def save_clip(frames, fps: int, stem: str) -> dict:
    """Write mp4 (imageio-ffmpeg) plus first/last frame PNGs; GIF fallback, never silent."""
    first, last = frames[0], frames[-1]
    first.save(OUT / f"{stem}_first.png")
    last.save(OUT / f"{stem}_last.png")
    info = {"width": first.width, "height": first.height, "frames": len(frames), "fps": fps}
    try:
        import imageio.v2 as imageio
        import numpy as np

        path = OUT / f"{stem}.mp4"
        imageio.mimwrite(path, [np.asarray(f.convert("RGB")) for f in frames], fps=fps, codec="libx264",
                         quality=8, macro_block_size=1)
        info.update(container="mp4", path=path.name, bytes=path.stat().st_size)
    except Exception as exc:
        path = OUT / f"{stem}.gif"
        frames[0].save(path, save_all=True, append_images=frames[1:], duration=int(1000 / fps), loop=0)
        info.update(container="gif", path=path.name, bytes=path.stat().st_size,
                    mp4_error=f"{type(exc).__name__}: {exc}"[:500])
    info["duration_seconds"] = round(len(frames) / fps, 2)
    return info


def step_callback(label: str, timings: list):
    last = [time.perf_counter()]

    def cb(pipe, step, timestep, callback_kwargs):
        t = time.perf_counter()
        dt = t - last[0]
        last[0] = t
        timings.append(round(dt, 2))
        log_progress({"phase": label, "event": "step", "step": step, "step_seconds": round(dt, 2),
                      "rss_gib": round(MEM._rss_tree() / 2**30, 2)})
        return callback_kwargs

    return cb


# ---------------------------------------------------------------- candidates
ANIMATEDIFF_PROMPTS = [
    ("01_fox_snow", "a red fox walking through fresh snow at dawn, photographic"),
    ("02_city_rain", "a futuristic city street at night in rain, neon reflections, camera slowly panning"),
    ("03_ocean_waves", "ocean waves crashing on dark rocks, slow motion, cinematic"),
]
WAN_PROMPTS = [
    ("01_fox_snow", "a red fox walking through fresh snow at dawn, photographic"),
]
WAN_NEGATIVE = (
    "Bright tones, overexposed, static, blurred details, subtitles, worst quality, low quality, "
    "JPEG compression residue, ugly, incomplete, extra fingers, deformed, still picture, cluttered background"
)


def run_animatediff(torch) -> None:
    from huggingface_hub import hf_hub_download, snapshot_download

    base_repo, adapter_repo = "emilianJR/epiCRealism", "ByteDance/AnimateDiff-Lightning"
    adapter_file = "animatediff_lightning_4step_diffusers.safetensors"
    cfg = {"steps": 4, "guidance_scale": 1.0, "num_frames": 16, "height": 512, "width": 512, "fps": 8,
           "scheduler": "EulerDiscrete(timestep_spacing=trailing, beta_schedule=linear)", "dtype": "float32",
           "decode_chunk_size": 2, "vae_slicing": True,
           "seed": SEED, "prompts": [p for _, p in ANIMATEDIFF_PROMPTS]}
    RESULT["config"] = cfg

    with Phase("download") as ph:
        base_rev, adapter_rev = resolve_revision(base_repo), resolve_revision(adapter_repo)
        base_path = Path(snapshot_download(
            base_repo, revision=base_rev,
            ignore_patterns=["*.ckpt", "*.onnx", "*.msgpack", "*.h5", "safety_checker/*", "*.md", "*.png", "*.jpg"],
        ))
        adapter_path = Path(hf_hub_download(adapter_repo, adapter_file, revision=adapter_rev))
        ph.extra = {"bytes": dir_bytes(base_path) + adapter_path.stat().st_size}
        ph.extra["gib"] = round(ph.extra["bytes"] / 2**30, 2)
        record_model(base_repo, base_rev, "base SD1.5 checkpoint", license_tag=license_of(base_repo, base_rev))
        record_model(adapter_repo, adapter_rev, "motion adapter", [adapter_file],
                     license_tag=license_of(adapter_repo, adapter_rev))

    with Phase("load"):
        from diffusers import AnimateDiffPipeline, EulerDiscreteScheduler, MotionAdapter
        from safetensors.torch import load_file

        adapter = MotionAdapter().to("cpu", torch.float32)
        adapter.load_state_dict(load_file(str(adapter_path), device="cpu"))
        pipe = AnimateDiffPipeline.from_pretrained(str(base_path), motion_adapter=adapter, torch_dtype=torch.float32)
        pipe.scheduler = EulerDiscreteScheduler.from_config(
            pipe.scheduler.config, timestep_spacing="trailing", beta_schedule="linear"
        )
        pipe.vae.enable_slicing()
        pipe.set_progress_bar_config(disable=True)

    clips = []
    for slug, prompt in ANIMATEDIFF_PROMPTS:
        timings: list = []
        with Phase(f"generate_{slug}") as ph:
            out = pipe(
                prompt=prompt, guidance_scale=cfg["guidance_scale"], num_inference_steps=cfg["steps"],
                num_frames=cfg["num_frames"], height=cfg["height"], width=cfg["width"],
                decode_chunk_size=cfg["decode_chunk_size"],
                generator=torch.Generator("cpu").manual_seed(SEED),
                callback_on_step_end=step_callback(f"generate_{slug}", timings),
            )
            denoise_seconds = round(sum(timings), 2)
            clip = save_clip(out.frames[0], cfg["fps"], slug)
            ph.extra = {"prompt": prompt, "step_seconds": timings, "denoise_seconds": denoise_seconds, "output": clip}
        rec = RESULT["phases"][f"generate_{slug}"]
        rec["seconds_per_frame"] = round(rec["seconds"] / clip["frames"], 2)
        rec["decode_and_save_seconds"] = round(rec["seconds"] - denoise_seconds, 2)
        clips.append(rec)
        write_result()
    summarize(clips)


def t5_embed(tokenizer, text_encoder, prompt: str, torch, max_len: int = 512):
    """Mirrors WanPipeline._get_t5_prompt_embeds (diffusers 0.41): trim to real length, zero-pad."""
    inputs = tokenizer([prompt], padding="max_length", max_length=max_len, truncation=True,
                       add_special_tokens=True, return_attention_mask=True, return_tensors="pt")
    ids, mask = inputs.input_ids, inputs.attention_mask
    seq_lens = mask.gt(0).sum(dim=1).long()
    with torch.no_grad():
        emb = text_encoder(ids, mask).last_hidden_state
    emb = [u[:v] for u, v in zip(emb, seq_lens)]
    emb = torch.stack([torch.cat([u, u.new_zeros(max_len - u.size(0), u.size(1))]) for u in emb])
    return emb.to(torch.float32)


def run_wan(torch) -> None:
    from huggingface_hub import snapshot_download

    repo = "Wan-AI/Wan2.1-T2V-1.3B-Diffusers"
    cfg = {"steps": 50, "guidance_scale": 5.0, "num_frames": 17, "height": 192, "width": 320, "fps": 16,
           "transformer_dtype": "float32", "vae_dtype": "float32", "text_encoder_dtype": "bfloat16",
           "seed": SEED, "prompts": [p for _, p in WAN_PROMPTS], "negative_prompt": WAN_NEGATIVE,
           "note": "320x192 is below Wan's 480p training resolution: a feasibility floor, not a quality setting"}
    RESULT["config"] = cfg

    with Phase("download") as ph:
        rev = resolve_revision(repo)
        path = Path(snapshot_download(repo, revision=rev, ignore_patterns=["*.md", "*.png", "*.jpg", "*.gif", "*.mp4"]))
        ph.extra = {"bytes": dir_bytes(path)}
        ph.extra["gib"] = round(ph.extra["bytes"] / 2**30, 2)
        record_model(repo, rev, "text-to-video pipeline", license_tag=license_of(repo, rev))

    from transformers import AutoTokenizer, UMT5EncoderModel

    with Phase("load_text_encoder"):
        tokenizer = AutoTokenizer.from_pretrained(str(path), subfolder="tokenizer")
        text_encoder = UMT5EncoderModel.from_pretrained(str(path), subfolder="text_encoder", torch_dtype=torch.bfloat16)
        text_encoder.eval()

    embeds = {}
    with Phase("encode_prompts"):
        for slug, prompt in WAN_PROMPTS:
            embeds[slug] = t5_embed(tokenizer, text_encoder, prompt, torch)
        negative = t5_embed(tokenizer, text_encoder, WAN_NEGATIVE, torch)
    del text_encoder, tokenizer
    gc.collect()

    with Phase("load_denoiser"):
        from diffusers import AutoencoderKLWan, WanPipeline

        vae = AutoencoderKLWan.from_pretrained(str(path), subfolder="vae", torch_dtype=torch.float32)
        pipe = WanPipeline.from_pretrained(str(path), vae=vae, text_encoder=None, tokenizer=None,
                                           torch_dtype=torch.float32)
        pipe.set_progress_bar_config(disable=True)

    clips = []
    for slug, prompt in WAN_PROMPTS:
        timings: list = []
        with Phase(f"generate_{slug}") as ph:
            out = pipe(
                prompt_embeds=embeds[slug], negative_prompt_embeds=negative,
                guidance_scale=cfg["guidance_scale"], num_inference_steps=cfg["steps"],
                num_frames=cfg["num_frames"], height=cfg["height"], width=cfg["width"],
                generator=torch.Generator("cpu").manual_seed(SEED), output_type="pil",
                callback_on_step_end=step_callback(f"generate_{slug}", timings),
            )
            denoise_seconds = round(sum(timings), 2)
            clip = save_clip(out.frames[0], cfg["fps"], slug)
            ph.extra = {"prompt": prompt, "step_seconds": timings, "denoise_seconds": denoise_seconds, "output": clip}
        rec = RESULT["phases"][f"generate_{slug}"]
        rec["seconds_per_frame"] = round(rec["seconds"] / clip["frames"], 2)
        rec["decode_and_save_seconds"] = round(rec["seconds"] - denoise_seconds, 2)
        clips.append(rec)
        write_result()
    summarize(clips)


def summarize(clips: list) -> None:
    phases = RESULT["phases"]
    load_seconds = sum(v["seconds"] for k, v in phases.items() if k.startswith("load"))
    gens = [c["seconds"] for c in clips]
    RESULT["summary"] = {
        "download_seconds": phases.get("download", {}).get("seconds"),
        "download_gib": phases.get("download", {}).get("gib"),
        "load_seconds": round(load_seconds, 2),
        "prompt_encode_seconds": phases.get("encode_prompts", {}).get("seconds"),
        "clips_completed": len(clips),
        "generation_seconds_each": gens,
        "generation_seconds_mean": round(sum(gens) / len(gens), 2) if gens else None,
        "seconds_per_frame_each": [c["seconds_per_frame"] for c in clips],
        "output_resolution": f'{clips[0]["output"]["width"]}x{clips[0]["output"]["height"]}' if clips else None,
        "frames_per_clip": clips[0]["output"]["frames"] if clips else None,
        "clip_duration_seconds": clips[0]["output"]["duration_seconds"] if clips else None,
        "peak_rss_gib_overall": round(MEM.global_peak_rss / 2**30, 2),
        "peak_swap_used_gib_overall": max((v.get("peak_swap_used_gib") or 0) for v in phases.values()),
    }


def main() -> int:
    write_result()
    rc = 1
    try:
        with Phase("import_torch"):
            import torch
        RESULT["torch_threads"] = torch.get_num_threads()
        RESULT["torch_interop_threads"] = torch.get_num_interop_threads()
        log_progress({"event": "torch", "version": torch.__version__, "threads": torch.get_num_threads()})
        torch.set_grad_enabled(False)
        if CANDIDATE == "animatediff-lightning":
            run_animatediff(torch)
        elif CANDIDATE == "wan21-1.3b":
            run_wan(torch)
        else:
            raise ValueError(f"unknown CANDIDATE {CANDIDATE!r}")
        RESULT["completed"] = True
        rc = 0
    except Exception:
        # The failing Phase already recorded the failure; record it here only if it escaped a phase.
        if RESULT["failure"] is None:
            RESULT["failure"] = {"phase": RESULT.get("current_phase"), "traceback": traceback.format_exc()[-6000:]}
        traceback.print_exc()
    finally:
        RESULT["finished_utc"] = now_utc()
        RESULT["summary"].setdefault("peak_rss_gib_overall", round(MEM.global_peak_rss / 2**30, 2))
        RESULT.pop("current_phase", None) if RESULT["completed"] else None
        MEM.stop()
        write_result()
        print(json.dumps(RESULT["summary"], indent=2), flush=True)
    return rc


if __name__ == "__main__":
    sys.exit(main())
