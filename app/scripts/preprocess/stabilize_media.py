"""Stabilize shaky B-roll before the agent picks shots: two-pass vidstab, or ffmpeg's built-in deshake when the
ffmpeg build has no libvidstab (some Homebrew builds). Only hand-held jitter triggers it: on a smooth pan vidstab can
flatten the intended move, so those clips are left alone.
"""
import hashlib
import os
import subprocess
import tempfile

SHAKY_JITTER = 1.0  # quality.json jitter of hand-held shake; smooth pans stay under it and are left alone
_FILTERS = None


def has_vidstab():
    global _FILTERS
    if _FILTERS is None:
        res = subprocess.run(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True, errors="replace")
        _FILTERS = res.stdout or ""
    return "vidstabtransform" in _FILTERS


def _ok(path):
    res = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                         capture_output=True, text=True)
    try:
        return res.returncode == 0 and float(res.stdout.strip()) > 0
    except ValueError:
        return False


def stabilize(src, dst, vcodec):
    """Write a stabilized copy of src to dst; returns dst, or src when every attempt failed."""
    src, dst = os.path.abspath(src), os.path.abspath(dst)  # ffmpeg runs in a temp cwd below
    if os.path.isfile(dst) and _ok(dst):
        return dst
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + ".tmp.mp4"
    with tempfile.TemporaryDirectory() as work:
        if has_vidstab():
            # vidstab's file option cannot hold a Windows drive colon, so the transforms file is relative to cwd.
            detect = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vf",
                                     "vidstabdetect=shakiness=6:accuracy=12:result=t.trf", "-f", "null", "-"],
                                    cwd=work, capture_output=True)
            vf = ("vidstabtransform=input=t.trf:smoothing=15:optzoom=1:interpol=bicubic,unsharp=5:5:0.6:3:3:0.0"
                  if detect.returncode == 0 else "deshake")
        else:
            vf = "deshake"
        for codec in ([vcodec] if vcodec else []) + [["-c:v", "libx264", "-preset", "superfast", "-crf", "20"]]:
            res = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", vf, "-pix_fmt", "yuv420p", *codec,
                                  "-g", "30", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmp],
                                 cwd=work, capture_output=True)
            if res.returncode == 0 and _ok(tmp):
                os.replace(tmp, dst)
                return dst
    if os.path.exists(tmp):
        os.remove(tmp)
    return src


def stable_path(src, out_dir):
    tag = hashlib.sha1(os.path.abspath(src).encode("utf-8")).hexdigest()[:8]
    return os.path.join(out_dir, f"{tag}-{os.path.splitext(os.path.basename(src))[0]}.mp4")
