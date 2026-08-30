#!/usr/bin/env bash
# Rebuild the source plates from the original phone clip.
#
#   ./prep.sh /path/to/VID20260829WA0031.mp4
#
# The original is a 576x784 vertical file whose live footage occupies a
# 576x512 band at y=228. A burned-in sticker caption covers everything below
# y~500, so the usable picture is the 576x250 band at y=228.
set -euo pipefail
SRC="${1:?usage: prep.sh <original.mp4>}"
cd "$(dirname "$0")"
mkdir -p assets
cp -f "$SRC" src.mp4

# --- live footage: crop away the caption, then two-pass stabilisation -------
ffmpeg -v error -t 26.0 -i src.mp4 -an -vf "crop=576:250:0:228" \
       -c:v libx264 -crf 12 -preset veryfast assets/live_raw.mp4 -y
ffmpeg -v error -i assets/live_raw.mp4 \
       -vf "vidstabdetect=shakiness=6:accuracy=15:result=vstab.trf" -f null /dev/null
ffmpeg -v error -i assets/live_raw.mp4 \
       -vf "vidstabtransform=input=vstab.trf:smoothing=24:optzoom=1:zoomspeed=0.15:interpol=bicubic:crop=black,unsharp=5:5:0.5:5:5:0.0" \
       -c:v libx264 -crf 12 -preset veryfast assets/live_stab.mp4 -y

# --- stills: de-letterboxed from the montage that follows the live footage --
ffmpeg -v error -ss 29.4 -i src.mp4 -frames:v 1 -vf "crop=576:436:0:174" assets/stillA.png -y
ffmpeg -v error -i assets/stillA.png -vf "crop=576:340:0:44"               assets/stillA_c.png -y
ffmpeg -v error -ss 36.2 -i src.mp4 -frames:v 1 -vf "crop=576:330:0:227"  assets/stillB.png -y
ffmpeg -v error -ss 38.5 -i src.mp4 -frames:v 1 -vf "crop=576:328:0:228"  assets/stillC.png -y

# --- logo lifted from the original end card --------------------------------
ffmpeg -v error -ss 45 -i src.mp4 -frames:v 1 logo_raw.png -y
python3 extract_logo.py

echo "plates ready"
