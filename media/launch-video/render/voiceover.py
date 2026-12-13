"""Voiceover for the launch video: Kokoro-82M (kokoro-onnx), local, no accounts.

Reads the table in voiceover.md, makes one 48 kHz WAV per line in out/vo/, checks
each line fits its window, places the lines at their start times, normalises to
-16 LUFS (two-pass loudnorm, true peak -1.5 dB) and muxes AAC 192 kbps stereo into
the silent MP4 with the video stream copied:

    out/cosmoxyn-loom-launch-silent.mp4  ->  out/cosmoxyn-loom-launch.mp4

Run from media/launch-video with the venv (see README.md):
    .venv/bin/python -I render/voiceover.py
"""

import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / "out"
VO = OUT / "vo"
SILENT = OUT / "cosmoxyn-loom-launch-silent.mp4"
VOICED = OUT / "cosmoxyn-loom-launch.mp4"
MODEL = HERE / "tts-models" / "kokoro-v1.0.onnx"
VOICES = HERE / "tts-models" / "voices-v1.0.bin"
VOICE = "af_heart"
RATE = 48000
TARGET_I = -16.0
TARGET_TP = -1.5
TARGET_LRA = 11.0
MAX_SPEED = 1.05


def run(*args: str) -> str:
    done = subprocess.run(args, capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit(f"{args[0]} failed ({done.returncode}):\n{done.stderr[-2000:]}")
    return done.stdout + done.stderr


def duration(path: Path) -> float:
    return float(
        run(
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "csv=p=0", str(path),
        ).strip()
    )


def read_script() -> list[dict]:
    rows = []
    for line in (HERE / "voiceover.md").read_text().splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) != 6 or not re.fullmatch(r"\d+", cells[0]):
            continue
        number, beat, start, end, speed, say = cells
        rows.append(
            {
                "n": int(number),
                "beat": beat,
                "start": float(start),
                "end_by": float(end),
                "speed": float(speed),
                "say": say,
            }
        )
    if not rows:
        sys.exit("no lines found in voiceover.md")
    return rows


def synthesise(rows: list[dict]) -> None:
    VO.mkdir(parents=True, exist_ok=True)
    kokoro = Kokoro(str(MODEL), str(VOICES))
    for row in rows:
        if row["speed"] > MAX_SPEED:
            sys.exit(f"line {row['n']}: speed {row['speed']} is over {MAX_SPEED}")
        samples, sr = kokoro.create(
            row["say"], voice=VOICE, speed=row["speed"], lang="en-us"
        )
        raw = VO / f"{row['n']:02d}-24k.wav"
        sf.write(raw, np.asarray(samples, dtype=np.float32), sr)
        wav = VO / f"{row['n']:02d}.wav"
        run(
            "ffmpeg", "-loglevel", "error", "-y", "-i", str(raw),
            "-af", f"aresample={RATE}:filter_size=64:phase_shift=10:cutoff=0.97", "-ac", "1", "-c:a", "pcm_s24le",
            str(wav),
        )
        row["wav"] = wav
        row["dur"] = duration(wav)
        row["end"] = row["start"] + row["dur"]
        row["fits"] = row["end"] <= row["end_by"] + 1e-6


def table(rows: list[dict]) -> str:
    lines = [
        "| # | Beat | Start | End | Ends by | Fits | Line |",
        "| -- | -- | -- | -- | -- | -- | -- |",
    ]
    for r in rows:
        lines.append(
            f"| {r['n']} | {r['beat']} | {r['start']:.2f} | {r['end']:.2f} | "
            f"{r['end_by']:.2f} | {'yes' if r['fits'] else 'NO'} | {r['say']} |"
        )
    return "\n".join(lines)


def mix(rows: list[dict], length: float) -> Path:
    inputs: list[str] = []
    chains = []
    for i, r in enumerate(rows):
        inputs += ["-i", str(r["wav"])]
        delay = round(r["start"] * 1000)
        chains.append(f"[{i}:a]adelay={delay}:all=1[a{i}]")
    labels = "".join(f"[a{i}]" for i in range(len(rows)))
    graph = ";".join(chains) + (
        f";{labels}amix=inputs={len(rows)}:normalize=0:dropout_transition=0,"
        f"apad=whole_dur={length},atrim=0:{length}[m]"
    )
    placed = VO / "placed.wav"
    run(
        "ffmpeg", "-loglevel", "error", "-y", *inputs, "-filter_complex", graph,
        "-map", "[m]", "-ar", str(RATE), "-c:a", "pcm_s24le", str(placed),
    )
    # Two-pass loudnorm: measure, then apply with the measured values.
    first = run(
        "ffmpeg", "-hide_banner", "-i", str(placed), "-af",
        f"loudnorm=I={TARGET_I}:TP={TARGET_TP}:LRA={TARGET_LRA}:print_format=json",
        "-f", "null", "-",
    )
    measured = json.loads(first[first.rindex("{") : first.rindex("}") + 1])
    voice = VO / "voice.wav"
    run(
        "ffmpeg", "-loglevel", "error", "-y", "-i", str(placed), "-af",
        f"loudnorm=I={TARGET_I}:TP={TARGET_TP}:LRA={TARGET_LRA}"
        f":measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
        f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
        f":offset={measured['target_offset']}:linear=true,"
        f"aresample={RATE},apad=whole_dur={length},atrim=0:{length}",
        "-ac", "2", "-ar", str(RATE), "-c:a", "pcm_s24le", str(voice),
    )
    return voice


def main() -> None:
    if not SILENT.exists():
        sys.exit(f"{SILENT} is missing: npm run render first")
    rows = read_script()
    synthesise(rows)
    print(table(rows))
    if not all(r["fits"] for r in rows):
        sys.exit("a line does not fit its window: tighten it in voiceover.md")
    length = duration(SILENT)
    voice = mix(rows, length)
    run(
        "ffmpeg", "-loglevel", "error", "-y", "-i", str(SILENT), "-i", str(voice),
        "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-ac", "2", "-ar", str(RATE), "-t", f"{length}", "-movflags", "+faststart",
        str(VOICED),
    )
    print(f"\n{VOICED}")


if __name__ == "__main__":
    main()
