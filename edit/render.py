# -*- coding: utf-8 -*-
"""Assemble the MySkills Foundation donor acknowledgement film."""
import os, subprocess, sys

BASE = os.path.dirname(os.path.abspath(__file__))
os.chdir(BASE)
OUT = "sections"; os.makedirs(OUT, exist_ok=True)

W, H, FPS = 1080, 1920, 30
WIN_X, WIN_CY = 72, 700
LIVE = "assets/live_stab.mp4"
LIVE_CROP = "crop=512:250:32:0"

# footage grade, applied to the sharp window only
GRADE = ("eq=contrast=1.07:saturation=1.12:gamma=0.975:brightness=0.005,"
         "unsharp=5:5:0.55:5:5:0.0")

# background fill: tiny -> blur -> big, then tint + vignette are overlaid
def bg_chain(src):
    return (f"[{src}]scale=216:-1,gblur=sigma=7,"
            f"scale={W}:{H}:force_original_aspect_ratio=increase:flags=bicubic,"
            f"crop={W}:{H},colorlevels=romax=0.62:gomax=0.62:bomax=0.62,eq=saturation=0.5,setsar=1[bgr]")

TEXT_IN = "fade=t=in:st=0.20:d=0.65:alpha=1"
TEXT_Y  = "'24*(1-min(1,max(0,(t-0.20)/0.65)))'"

def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode:
        print(" ".join(cmd)[:400]); print(p.stderr[-3000:]); sys.exit(1)

def render_live(name, ss, dur, text_png, win_h=457):
    top = WIN_CY - win_h // 2
    fc = (
        f"[0:v]{LIVE_CROP},setsar=1,split=2[a][b];"
        + bg_chain("a").replace("[a]", "[a]") + ";"
        f"[bgr][1:v]overlay=0:0[bg1];"
        f"[bg1][2:v]overlay=0:0[bg2];"
        f"[b]scale=936:{win_h}:flags=lanczos,{GRADE},format=rgba[win];"
        f"[3:v]format=gray[m];[win][m]alphamerge[wa];"
        f"[bg2][wa]overlay={WIN_X}:{top}[c1];"
        f"[c1][4:v]overlay=0:0[c2];"
        f"[5:v]format=rgba,{TEXT_IN}[tx];"
        f"[c2][tx]overlay=0:{TEXT_Y}:format=auto,format=yuv420p[v]"
    )
    run(["ffmpeg","-v","error","-ss",str(ss),"-t",str(dur),"-i",LIVE,
         "-loop","1","-i","gfx/bg_tint.png","-loop","1","-i","gfx/bg_vignette.png",
         "-loop","1","-i","gfx/mask_live.png","-loop","1","-i","gfx/chrome_live.png",
         "-loop","1","-i",text_png,
         "-filter_complex",fc,"-map","[v]","-t",str(dur),"-r",str(FPS),
         "-c:v","libx264","-crf","16","-preset","medium","-pix_fmt","yuv420p",
         f"{OUT}/{name}.mp4","-y"])

def render_still(name, img, dur, text_png, chrome, mask, win_h, z0, z1):
    top = WIN_CY - win_h // 2
    n = int(round(dur * FPS))
    big_w = 936 * 3
    zexpr = f"'{z0}+({z1}-{z0})*on/{n-1}'"
    fc = (
        f"[0:v]setsar=1,split=2[a][b];"
        + bg_chain("a") + ";"
        f"[bgr][1:v]overlay=0:0[bg1];"
        f"[bg1][2:v]overlay=0:0[bg2];"
        f"[b]scale={big_w}:-1:flags=lanczos,{GRADE},"
        f"zoompan=z={zexpr}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':"
        f"d=1:s=936x{win_h}:fps={FPS},format=rgba[win];"
        f"[3:v]format=gray[m];[win][m]alphamerge[wa];"
        f"[bg2][wa]overlay={WIN_X}:{top}[c1];"
        f"[c1][4:v]overlay=0:0[c2];"
        f"[5:v]format=rgba,{TEXT_IN}[tx];"
        f"[c2][tx]overlay=0:{TEXT_Y}:format=auto,format=yuv420p[v]"
    )
    run(["ffmpeg","-v","error","-loop","1","-framerate",str(FPS),"-t",str(dur),"-i",img,
         "-loop","1","-i","gfx/bg_tint.png","-loop","1","-i","gfx/bg_vignette.png",
         "-loop","1","-i",f"gfx/{mask}","-loop","1","-i",f"gfx/{chrome}",
         "-loop","1","-i",text_png,
         "-filter_complex",fc,"-map","[v]","-t",str(dur),"-r",str(FPS),
         "-c:v","libx264","-crf","16","-preset","medium","-pix_fmt","yuv420p",
         f"{OUT}/{name}.mp4","-y"])

def render_card(name, img, dur, z0=1.0, z1=1.0):
    n = int(round(dur * FPS))
    if z0 == z1 == 1.0:
        vf = f"scale={W}:{H},setsar=1,format=yuv420p"
    else:
        vf = (f"scale={W*2}:-1:flags=lanczos,"
              f"zoompan=z='{z0}+({z1}-{z0})*on/{n-1}':x='iw/2-(iw/zoom/2)':"
              f"y='ih/2-(ih/zoom/2)':d=1:s={W}x{H}:fps={FPS},setsar=1,format=yuv420p")
    run(["ffmpeg","-v","error","-loop","1","-framerate",str(FPS),"-t",str(dur),"-i",img,
         "-vf",vf,"-t",str(dur),"-r",str(FPS),
         "-c:v","libx264","-crf","16","-preset","medium","-pix_fmt","yuv420p",
         f"{OUT}/{name}.mp4","-y"])


def render_card2(name, bg_png, fg_png, dur, z0=1.0, z1=1.0,
                 fg_st=0.55, fg_d=0.75, rise=20):
    """Card whose content fades up after the incoming transition has landed."""
    n = int(round(dur * FPS))
    if z0 == z1 == 1.0:
        bgf = f"[0:v]scale={W}:{H},setsar=1[bgv]"
    else:
        bgf = (f"[0:v]scale={W*2}:-1:flags=lanczos,"
               f"zoompan=z='{z0}+({z1}-{z0})*on/{n-1}':x='iw/2-(iw/zoom/2)':"
               f"y='ih/2-(ih/zoom/2)':d=1:s={W}x{H}:fps={FPS},setsar=1[bgv]")
    yexp = f"'{rise}*(1-min(1,max(0,(t-{fg_st})/{fg_d})))'"
    fc = (f"{bgf};"
          f"[1:v]format=rgba,fade=t=in:st={fg_st}:d={fg_d}:alpha=1[fg];"
          f"[bgv][fg]overlay=0:{yexp}:format=auto,format=yuv420p[v]")
    run(["ffmpeg","-v","error","-loop","1","-framerate",str(FPS),"-t",str(dur),"-i",bg_png,
         "-loop","1","-framerate",str(FPS),"-t",str(dur),"-i",fg_png,
         "-filter_complex",fc,"-map","[v]","-t",str(dur),"-r",str(FPS),
         "-c:v","libx264","-crf","16","-preset","medium","-pix_fmt","yuv420p",
         f"{OUT}/{name}.mp4","-y"])

SECTIONS = [
    ("s1", 4.80), ("s2", 4.80), ("s3", 5.40), ("s4", 6.20),
    ("s5", 5.80), ("s6", 5.60), ("s7", 5.60), ("s8", 6.60), ("s9", 6.60),
]
TRANS = [0.45, 0.45, 0.45, 0.60, 0.60, 0.60, 0.80, 0.80]

def build_all():
    render_live("s1", 0.70, 4.80, "gfx/t1.png")
    render_live("s2", 6.20, 4.80, "gfx/t2.png")
    render_live("s3", 11.40, 5.40, "gfx/t3.png")
    render_live("s4", 19.60, 6.20, "gfx/t4.png")
    render_still("s5", "assets/stillA_c.png", 5.80, "gfx/t5.png",
                 "chrome_A.png", "mask_A.png", 553, 1.00, 1.09)
    render_still("s6", "assets/stillB.png", 5.60, "gfx/t6.png",
                 "chrome_B.png", "mask_B.png", 536, 1.09, 1.00)
    render_still("s7", "assets/stillC.png", 5.60, "gfx/t7.png",
                 "chrome_C.png", "mask_C.png", 533, 1.00, 1.07)
    render_card2("s8", "gfx/card_statement_bg.png", "gfx/card_statement_fg.png",
                 6.60, 1.00, 1.035, fg_st=0.60, fg_d=0.85, rise=22)
    render_card2("s9", "gfx/card_end_bg.png", "gfx/card_end_fg.png",
                 6.60, fg_st=0.55, fg_d=0.80, rise=18)

if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    if which == "all":
        build_all()
    else:
        globals()["build_" + which]()
    print("sections rendered")
