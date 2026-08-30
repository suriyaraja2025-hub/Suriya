import os, subprocess, sys
os.chdir(os.path.dirname(os.path.abspath(__file__)))

DUR   = [4.80, 4.80, 5.40, 6.20, 5.80, 5.60, 5.60, 6.60, 6.60]
TRANS = [0.45, 0.45, 0.45, 0.60, 0.60, 0.60, 0.80, 0.80]

# xfade offsets
total, offsets = DUR[0], []
for i, t in enumerate(TRANS):
    offsets.append(round(total - t, 3))
    total = round(total + DUR[i + 1] - t, 3)
print("final duration", total)
for i, o in enumerate(offsets):
    print(f"  s{i+2} enters at {o}")

parts, prev = [], "[0:v]"
for i, (o, t) in enumerate(zip(offsets, TRANS)):
    lbl = f"[x{i}]"
    parts.append(f"{prev}[{i+1}:v]xfade=transition=fade:duration={t}:offset={o}{lbl}")
    prev = lbl
parts.append(f"{prev}fade=t=in:st=0:d=0.9,format=yuv420p[v]")

afo = round(total - 2.6, 3)
parts.append(
    f"[9:a]atrim=0:{total},asetpts=N/SR/TB,adeclip,highpass=f=40,"
    f"loudnorm=I=-16:TP=-1.5:LRA=11,"
    f"afade=t=in:st=0:d=1.6,afade=t=out:st={afo}:d=2.6[a]")

cmd = ["ffmpeg","-v","error"]
for i in range(9):
    cmd += ["-i", f"sections/s{i+1}.mp4"]
cmd += ["-i", "src.mp4",
        "-filter_complex", ";".join(parts),
        "-map","[v]","-map","[a]","-t",str(total),
        "-c:v","libx264","-profile:v","high","-level","4.0","-crf","18",
        "-preset","slow","-pix_fmt","yuv420p","-r","30",
        "-x264-params","keyint=60:min-keyint=30",
        "-c:a","aac","-b:a","192k","-ar","48000","-ac","2",
        "-movflags","+faststart",
        "../MySkills_Thank_You_Rex_Trading.mp4","-y"]
p = subprocess.run(cmd, capture_output=True, text=True)
if p.returncode:
    print(p.stderr[-4000:]); sys.exit(1)
print("rendered")
