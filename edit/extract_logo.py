# -*- coding: utf-8 -*-
"""Lift the MySkills wordmark off the original end card and clean it up.

The end card is a white band inside an otherwise black frame. We trim to the
artwork, flatten the JPEG mottling on the paper back to pure white, upscale 3x
and emit both an opaque copy (for white grounds) and an unmultiplied RGBA copy
(for the off-white end card).
"""
import os
import numpy as np
from PIL import Image, ImageFilter

os.chdir(os.path.dirname(os.path.abspath(__file__)))
a = np.asarray(Image.open("logo_raw.png").convert("RGB"))

# the white band
g = a.mean(axis=2)
rows = np.where(g.mean(axis=1) > 100)[0]
cols = np.where(g[rows.min():rows.max() + 1].mean(axis=0) > 100)[0]
art = a[rows.min():rows.max() + 1, cols.min():cols.max() + 1].astype(np.float32)
Image.fromarray(art.astype("uint8")).save("assets/logo_art.png")

# drop the dark compression border the frame edge leaves behind
while art.shape[0] and art[0].mean() < 200:     art = art[1:]
while art.shape[0] and art[-1].mean() < 200:    art = art[:-1]
while art.shape[1] and art[:, 0].mean() < 200:  art = art[:, 1:]
while art.shape[1] and art[:, -1].mean() < 200: art = art[:, :-1]

art[art.mean(axis=2) > 233] = 255.0
im = Image.fromarray(art.astype("uint8"))
im = im.resize((im.width * 3, im.height * 3), Image.LANCZOS)
im = im.filter(ImageFilter.UnsharpMask(radius=2.0, percent=70, threshold=3))
im.save("assets/logo_clean.png")

b = np.asarray(im).astype(np.float32)
alpha = np.clip(1.0 - b.min(axis=2) / 255.0, 0, 1)
alpha[alpha < 0.02] = 0.0
out = np.zeros((*b.shape[:2], 4), np.uint8)
safe = np.maximum(alpha, 1e-3)[..., None]
out[..., :3] = np.clip((b - 255 * (1 - safe)) / safe, 0, 255).astype(np.uint8)
out[..., 3] = (alpha * 255).astype(np.uint8)
Image.fromarray(out, "RGBA").save("assets/logo_clean_alpha.png")
print("logo extracted")
