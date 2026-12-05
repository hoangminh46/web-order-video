"""Mix and master every sound in a plan.json into one WAV, and report its loudness.

    PYTHONUTF8=1 python mix_audio.py <capcut/plan.json> <out.wav>
"""
import argparse
import json
import os
import shutil
import sys
import tempfile

from audio_master import MASTER_LUFS, MASTER_TP, loudness, master_file, mix_plan

sys.stdout.reconfigure(encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("plan_json")
    ap.add_argument("out_wav")
    args = ap.parse_args()

    mix_and_report(json.load(open(args.plan_json, encoding="utf-8")), args.out_wav)


def mix_and_report(plan, out_wav):
    """Mastered mix of the plan into out_wav, printing the CapCut and demo loudness against the standard."""
    total = max((it["at"] + it["dur"] for tr in plan.get("tracks", []) for it in tr.get("items", [])), default=1.0)
    with tempfile.TemporaryDirectory() as tmp:
        mixed = mix_plan(plan, total, os.path.join(tmp, "mix.wav"))
        # The un-mastered mix is what CapCut exports (it has no master bus), so report it as well as the master.
        raw_i, _, raw_pk = loudness(mixed)
        mastered = master_file(mixed, os.path.join(tmp, "master.wav"))
        out_i, _, out_pk = loudness(mastered)
        shutil.copyfile(mastered, out_wav)

    fmt = lambda v: "?" if v is None else f"{v:.1f}"  # noqa: E731
    print(f"Âm thanh: bản CapCut ~{fmt(raw_i)} LUFS (peak {fmt(raw_pk)} dBFS) | video {fmt(out_i)} LUFS (peak {fmt(out_pk)} dBFS), "
          f"chuẩn {MASTER_LUFS:.0f} LUFS / {MASTER_TP:.0f} dBTP")
    if raw_i is not None and abs(raw_i - MASTER_LUFS) > 1.5:
        print(f"  [WARN] Bản CapCut lệch chuẩn {raw_i - MASTER_LUFS:+.1f} LU: plan chưa qua audio_master hoặc volume bị sửa tay.")
    if raw_pk is not None and raw_pk > -0.1:
        print("  [WARN] Bản CapCut chạm 0 dBFS (sẽ vỡ tiếng khi xuất từ CapCut): giảm SFX/nhạc ở chỗ đỉnh.")


if __name__ == "__main__":
    main()
