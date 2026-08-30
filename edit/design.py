# -*- coding: utf-8 -*-
"""Graphics generator for the MySkills Foundation donor acknowledgement film."""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

BASE = os.path.dirname(os.path.abspath(__file__))
F    = os.path.join(BASE, "fonts")
GFX  = os.path.join(BASE, "gfx")
os.makedirs(GFX, exist_ok=True)
W, H = 1080, 1920

# ---------------------------------------------------------------- palette
NAVY_DEEP = (10, 19, 36)
NAVY      = (18, 33, 61)
WHITE     = (255, 255, 255)
OFFWHITE  = (244, 246, 250)
MUTED     = (166, 184, 214)
GOLD      = (242, 199, 68)
RED       = (211, 34, 42)
BLUE      = (43, 87, 196)
INK       = (16, 26, 46)
INK_SOFT  = (78, 94, 122)

MARGIN   = 84
WIN_W    = 936
WIN_X    = (W - WIN_W) // 2          # 72
WIN_CY   = 700                        # optical centre of every media window
WIN_R    = 24                         # corner radius
TEXT_TOP = 1180                       # text block top, locked across all sections

def font(name, size):
    return ImageFont.truetype(os.path.join(F, name), size)

M800 = lambda s: font("Montserrat-800.ttf", s)
M700 = lambda s: font("Montserrat-700.ttf", s)
M600 = lambda s: font("Montserrat-600.ttf", s)
I600 = lambda s: font("Inter-600.ttf", s)
I500 = lambda s: font("Inter-500.ttf", s)
I400 = lambda s: font("Inter-400.ttf", s)
SER_I = lambda s: font("SourceSerif4-400-Italic.ttf", s)
SER   = lambda s: font("SourceSerif4-600.ttf", s)

# ---------------------------------------------------------------- text utils
def text_w(draw, s, fnt, track=0):
    if not s:
        return 0
    w = sum(draw.textlength(c, font=fnt) for c in s)
    return w + track * (len(s) - 1)

def draw_tracked(draw, xy, s, fnt, fill, track=0.0, anchor="la"):
    """Draw a string with letter-spacing. anchor: 'la' left, 'ma' centred."""
    x, y = xy
    total = text_w(draw, s, fnt, track)
    if anchor.startswith("m"):
        x -= total / 2.0
    for c in s:
        draw.text((x, y), c, font=fnt, fill=fill)
        x += draw.textlength(c, font=fnt) + track
    return total

def wrap(draw, s, fnt, max_w, track=0.0):
    words, lines, cur = s.split(), [], ""
    for wd in words:
        trial = (cur + " " + wd).strip()
        if text_w(draw, trial, fnt, track) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur); cur = wd
    if cur:
        lines.append(cur)
    return lines

def para(draw, x, y, s, fnt, fill, max_w, leading, track=0.0, anchor="la"):
    for ln in wrap(draw, s, fnt, max_w, track):
        draw_tracked(draw, (x, y), ln, fnt, fill, track, anchor)
        y += leading
    return y

def rrect_mask(size, radius, supersample=4):
    """Anti-aliased rounded-rectangle mask (L)."""
    w, h = size
    m = Image.new("L", (w * supersample, h * supersample), 0)
    ImageDraw.Draw(m).rounded_rectangle(
        [0, 0, w * supersample - 1, h * supersample - 1],
        radius=radius * supersample, fill=255)
    return m.resize((w, h), Image.LANCZOS)

def win_rect(win_h):
    top = WIN_CY - win_h // 2
    return WIN_X, top, WIN_X + WIN_W, top + win_h

# ---------------------------------------------------------------- logo
_logo = Image.open(os.path.join(BASE, "assets", "logo_clean.png")).convert("RGB")
_logo_a = Image.open(os.path.join(BASE, "assets", "logo_clean_alpha.png")).convert("RGBA")

def logo_rgb(width):
    h = round(width * _logo.height / _logo.width)
    return _logo.resize((width, h), Image.LANCZOS)

def logo_rgba(width):
    h = round(width * _logo_a.height / _logo_a.width)
    return _logo_a.resize((width, h), Image.LANCZOS)

def logo_chip(img, x, y, logo_w=228, pad=17, radius=12):
    """White rounded plate carrying the logo, pasted into RGBA img."""
    lg = logo_rgb(logo_w)
    cw, ch = lg.width + pad * 2, lg.height + pad * 2
    chip = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    plate = Image.new("RGBA", (cw, ch), WHITE + (255,))
    chip.paste(plate, (0, 0), rrect_mask((cw, ch), radius))
    chip.paste(lg, (pad, pad))
    chip.putalpha(Image.composite(chip.split()[3], Image.new("L", (cw, ch), 0),
                                  rrect_mask((cw, ch), radius)))
    img.alpha_composite(chip, (x, y))
    return cw, ch

# ---------------------------------------------------------------- chrome
def make_chrome(win_h, out_name):
    """Window shadow + hairline border, logo chip and footer. Window interior
    stays fully transparent so the video below shows through."""
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    x0, y0, x1, y1 = win_rect(win_h)

    # soft drop shadow, then punch out the window interior
    sh = Image.new("L", (W, H), 0)
    ImageDraw.Draw(sh).rounded_rectangle([x0, y0 + 14, x1, y1 + 20],
                                         radius=WIN_R + 6, fill=170)
    sh = sh.filter(ImageFilter.GaussianBlur(26))
    hole = Image.new("L", (W, H), 255)
    hm = rrect_mask((WIN_W, win_h), WIN_R)
    hole.paste(Image.new("L", (WIN_W, win_h), 0), (x0, y0), hm)
    sh = Image.composite(sh, Image.new("L", (W, H), 0), hole)
    img.paste(Image.new("RGBA", (W, H), (0, 0, 0, 255)), (0, 0), sh)

    # hairline border sitting on the window edge
    ring = Image.new("L", (WIN_W + 4, win_h + 4), 0)
    ImageDraw.Draw(ring).rounded_rectangle(
        [1, 1, WIN_W + 2, win_h + 2], radius=WIN_R + 1, outline=255, width=2)
    ring = ring.filter(ImageFilter.GaussianBlur(0.6))
    img.paste(Image.new("RGBA", ring.size, (255, 255, 255, 64)), (x0 - 2, y0 - 2), ring)

    logo_chip(img, MARGIN, 118)

    # footer rule + wordmark
    d = ImageDraw.Draw(img)
    d.rectangle([MARGIN, 1690, W - MARGIN, 1691], fill=(255, 255, 255, 40))
    draw_tracked(d, (W // 2, 1726), "TRANSFORM   ·   ENTERPRISE   ·   LEAD",
                 I500(20), MUTED + (200,), track=4.2, anchor="ma")
    img.save(os.path.join(GFX, out_name))
    return y1  # window bottom

# ---------------------------------------------------------------- text block
def make_text(name, win_h=None, kicker=None, headline=None, body=None,
              accent=GOLD, head_size=64, kicker_size=23):
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    y = TEXT_TOP
    maxw = W - 2 * MARGIN

    d.rectangle([MARGIN, y, MARGIN + 76, y + 5], fill=accent + (255,))
    y += 36

    if kicker:
        y = para(d, MARGIN, y, kicker, I600(kicker_size), accent + (255,),
                 maxw, kicker_size + 14, track=3.4)
        y += 20
    if headline:
        y = para(d, MARGIN, y, headline, M700(head_size), WHITE + (255,),
                 maxw, round(head_size * 1.24), track=-0.4)
        y += 22
    if body:
        para(d, MARGIN, y, body, I400(33), MUTED + (255,), maxw - 40, 48)
    img.save(os.path.join(GFX, name))

# ---------------------------------------------------------------- cards
def bg_gradient(top=NAVY, bottom=NAVY_DEEP):
    g = Image.new("RGB", (1, H))
    px = g.load()
    for i in range(H):
        t = i / (H - 1)
        px[0, i] = tuple(round(top[c] + (bottom[c] - top[c]) * t) for c in range(3))
    return g.resize((W, H), Image.BILINEAR)

def vignette(strength=110):
    v = Image.new("L", (W, H), 0)
    ImageDraw.Draw(v).ellipse([-W * 0.16, H * 0.02, W * 1.16, H * 0.98], fill=255)
    v = v.filter(ImageFilter.GaussianBlur(170))
    return Image.eval(v, lambda p: round(strength * (1 - p / 255)))

def card_statement(name="card_statement.png"):
    img = bg_gradient().convert("RGBA")
    img.paste(Image.new("RGBA", (W, H), (0, 0, 0, 255)), (0, 0), vignette(120))
    d = ImageDraw.Draw(img)

    # quote mark
    draw_tracked(d, (W // 2, 600), "“", SER(230), (255, 255, 255, 34), anchor="ma")

    y = 830
    for ln in ["Your kindness and support",
               "mean a great deal", "to our students."]:
        draw_tracked(d, (W // 2, y), ln, SER_I(76), OFFWHITE + (255,), anchor="ma")
        y += 104

    d.rectangle([W // 2 - 46, y + 44, W // 2 + 46, y + 48], fill=GOLD + (255,))
    draw_tracked(d, (W // 2, y + 104), "MYSKILLS FOUNDATION", I600(24),
                 MUTED + (255,), track=5.0, anchor="ma")
    img.convert("RGB").save(os.path.join(GFX, name))

def card_end(name="card_end.png"):
    img = Image.new("RGBA", (W, H), OFFWHITE + (255,))
    d = ImageDraw.Draw(img)

    lg = logo_rgba(720)
    img.alpha_composite(lg, ((W - lg.width) // 2, 690))

    d.rectangle([W // 2 - 60, 960, W // 2 + 60, 964], fill=RED + (255,))

    draw_tracked(d, (W // 2, 1040), "WITH SINCERE THANKS TO", I600(25),
                 INK_SOFT + (255,), track=5.2, anchor="ma")
    draw_tracked(d, (W // 2, 1108), "REX TRADING SDN. BHD.", M700(56),
                 INK + (255,), track=0.6, anchor="ma")
    para(d, W // 2, 1216,
         "for a generous contribution to the students of MySkills Foundation",
         I400(31), INK_SOFT + (255,), 760, 46, anchor="ma")

    # brand dots
    cx, y = W // 2 - 76, 1360
    for col in (BLUE, RED, GOLD):
        d.ellipse([cx - 9, y - 9, cx + 9, y + 9], fill=col + (255,))
        cx += 76
    img.convert("RGB").save(os.path.join(GFX, name))

# ---------------------------------------------------------------- bg plates
def make_bg_plates():
    """Navy tint + vignette, overlaid on the blurred footage fill."""
    tint = bg_gradient((22, 40, 74), (7, 14, 28)).convert("RGBA")
    a = Image.new("L", (1, H))
    px = a.load()
    for i in range(H):
        t = i / (H - 1)
        px[0, i] = round(188 + 40 * t)        # heavier towards the bottom
    a = a.resize((W, H), Image.BILINEAR)
    tint.putalpha(a)
    tint.save(os.path.join(GFX, "bg_tint.png"))

    v = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    v.putalpha(vignette(120))
    v.save(os.path.join(GFX, "bg_vignette.png"))

# --------------------------------------------------- split cards (bg / fg)
def card_statement_split():
    bg = bg_gradient().convert("RGBA")
    bg.paste(Image.new("RGBA", (W, H), (0, 0, 0, 255)), (0, 0), vignette(120))
    bg.convert("RGB").save(os.path.join(GFX, "card_statement_bg.png"))

    fg = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(fg)
    draw_tracked(d, (W // 2, 600), "“", SER(230), (255, 255, 255, 34), anchor="ma")
    y = 830
    for ln in ["Your kindness and support",
               "mean a great deal", "to our students."]:
        draw_tracked(d, (W // 2, y), ln, SER_I(76), OFFWHITE + (255,), anchor="ma")
        y += 104
    d.rectangle([W // 2 - 46, y + 44, W // 2 + 46, y + 48], fill=GOLD + (255,))
    draw_tracked(d, (W // 2, y + 104), "MYSKILLS FOUNDATION", I600(24),
                 MUTED + (255,), track=5.0, anchor="ma")
    fg.save(os.path.join(GFX, "card_statement_fg.png"))

def card_end_split():
    Image.new("RGB", (W, H), OFFWHITE).save(os.path.join(GFX, "card_end_bg.png"))

    fg = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(fg)
    lg = logo_rgba(720)
    fg.alpha_composite(lg, ((W - lg.width) // 2, 690))
    d.rectangle([W // 2 - 60, 960, W // 2 + 60, 964], fill=RED + (255,))
    draw_tracked(d, (W // 2, 1040), "WITH SINCERE THANKS TO", I600(25),
                 INK_SOFT + (255,), track=5.2, anchor="ma")
    draw_tracked(d, (W // 2, 1108), "REX TRADING SDN. BHD.", M700(56),
                 INK + (255,), track=0.6, anchor="ma")
    para(d, W // 2, 1216,
         "for a generous contribution to the students of MySkills Foundation",
         I400(31), INK_SOFT + (255,), 760, 46, anchor="ma")
    cx, y = W // 2 - 76, 1360
    for col in (BLUE, RED, GOLD):
        d.ellipse([cx - 9, y - 9, cx + 9, y + 9], fill=col + (255,))
        cx += 76
    fg.save(os.path.join(GFX, "card_end_fg.png"))
