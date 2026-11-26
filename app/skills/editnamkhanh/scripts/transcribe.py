"""Vietnamese word timings with local faster-whisper large-v3 (CPU). Writes audio16k.wav and transcript.json to the
current folder and prints each line as it finishes. About 3x slower than the audio on this machine, so run it in the
background.

    PYTHONUTF8=1 python transcribe.py VIDEO
    PYTHONUTF8=1 python transcribe.py --words 5.5 9.3 20.5 23.3     (word timings of the ranges, from transcript.json)
"""
import json
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")


def words(pairs):
    T = json.load(open("transcript.json", encoding="utf-8"))
    for a, b in zip(pairs[::2], pairs[1::2]):
        ws = [w for s in T for w in s["w"] if w["s"] >= a - 0.3 and w["e"] <= b + 0.3]
        print(f"[{a}-{b}] " + " ".join(f"{w['w']}@{w['s']:.2f}-{w['e']:.2f}" for w in ws))


def main():
    if sys.argv[1] == "--words":
        return words([float(x) for x in sys.argv[2:]])
    import soundfile as sf
    from faster_whisper import WhisperModel
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", sys.argv[1], "-map", "0:a:0",
                    "-ac", "1", "-ar", "16000", "audio16k.wav"], check=True)
    audio, _ = sf.read("audio16k.wav", dtype="float32")   # an array: PyAV's open() fails on this machine
    model = WhisperModel("large-v3", device="cpu", compute_type="int8", cpu_threads=12)
    segs, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5)
    out = []
    for s in segs:
        out.append({"s": s.start, "e": s.end, "t": s.text.strip(),
                    "w": [{"w": w.word.strip(), "s": w.start, "e": w.end} for w in s.words]})
        print(f"{s.start:7.2f}-{s.end:7.2f} {s.text.strip()}", flush=True)
    json.dump(out, open("transcript.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)


if __name__ == "__main__":
    main()
