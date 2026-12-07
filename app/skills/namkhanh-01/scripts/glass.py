"""The glass pill and card PNGs: clear on transparency, grey frost, bright rim lit from the top-left, soft shadow."""
import os
import numpy as np
import cv2
from PIL import Image, PngImagePlugin

SS, MARGIN = 3, 46


def glass_png(w, h, r, path):
    """Draw a w x h glass piece (plus MARGIN of shadow on every side) and return the PNG's size."""
    spec = f"{int(w)}x{int(h)}r{int(r)}"
    if os.path.exists(path):
        try:
            with Image.open(path) as existing:
                if existing.info.get("glass_spec") == spec:
                    return existing.size
        except OSError:
            pass
    bw, bh = (w + 2 * MARGIN) * SS, (h + 2 * MARGIN) * SS
    yy, xx = np.mgrid[0:bh, 0:bw].astype(np.float32)
    cx, cy, R = bw / 2, bh / 2, r * SS
    qx, qy = np.abs(xx - cx) - (w * SS / 2 - R), np.abs(yy - cy) - (h * SS / 2 - R)
    sdf = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - R
    gx, gy = cv2.Sobel(sdf, cv2.CV_32F, 1, 0, ksize=3) / 8, cv2.Sobel(sdf, cv2.CV_32F, 0, 1, ksize=3) / 8
    d = np.maximum(-sdf, 0) / SS
    inside = np.clip(0.5 - sdf / SS, 0, 1)
    facing = -(gx * 0.6 + gy * 0.8)
    frost = 0.26 + 0.08 * (1 - yy / bh)
    rim = np.exp(-((d - 1.8) / 1.6) ** 2) * (0.45 + 0.55 * np.abs(facing))
    bevel = np.exp(-d / 11) * (np.clip(facing, 0, 1) * 0.30 + np.clip(-facing, 0, 1) * 0.42)
    line2 = np.exp(-((d - 12) / 3) ** 2) * 0.10
    white = np.clip(rim * 0.85 + bevel + line2, 0, 1) * inside
    smoke = frost * inside * (1 - white)     # grey frost lifts dark footage and still dims a white wall behind white text
    shadow = cv2.GaussianBlur((sdf < 0).astype(np.float32), (0, 0), 16 * SS)
    shadow = np.roll(shadow, 9 * SS, axis=0) * (1 - inside) * 0.34
    a = np.clip(white + smoke + shadow * (1 - white - smoke), 0, 1)
    lum = np.where(a > 1e-4, (white + smoke * 0.5) / np.maximum(a, 1e-4), 0)
    im = Image.fromarray(np.dstack([np.clip(lum * 255, 0, 255)] * 3 + [np.clip(a * 255, 0, 255)]).astype(np.uint8), "RGBA")
    im = im.resize((w + 2 * MARGIN, h + 2 * MARGIN), Image.LANCZOS)
    meta = PngImagePlugin.PngInfo()
    meta.add_text("glass_spec", spec)
    im.save(path, pnginfo=meta)
    return im.size
