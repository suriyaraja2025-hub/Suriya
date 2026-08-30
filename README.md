# MySkills Foundation — donor acknowledgement film

A re-cut of the Rex Trading Sdn. Bhd. donation clip, rebuilt as a
1080×1920 / 30fps piece for donor-facing use.

**Final file:** `MySkills_Thank_You_Rex_Trading.mp4` — 46.6s, H.264 high
profile, AAC 192k, −15.6 LUFS integrated / −1.5 dBTP.

## What changed from the original

The source was a 576×784 phone export with a sticker-font caption and emoji
burned into the pixels for its first 26 seconds, a mirrored-collage effect at
0:26, and a 7.7s static logo hold at the end.

| Problem | Fix |
| --- | --- |
| Burned-in caption over the lower 45% of frame | Cropped to the clean 576×250 band above it; the message is re-set as proper typography |
| Kaleidoscope collage at 0:26–0:29 | Cut |
| Heavy handheld shake | Two-pass `vidstab`, smoothing 24, `optzoom` |
| Flat overcast grade | Contrast/saturation lift plus post-upscale sharpening |
| Black letterbox bars | Footage sits in a rounded window over a blurred, navy-tinted fill of itself |
| One unbroken 26s take | Nine sections with 0.45–0.8s dissolves |
| Audio clipping at 0.0 dBFS | `adeclip`, then loudness-normalised with fades |
| 7.7s dead logo card | Animated end card carrying the donor credit |

## Structure

| In | Section | Source |
| --- | --- | --- |
| 0:00 | A Note of Thanks | live, truck and flag |
| 0:04 | Rex Trading Sdn. Bhd. | live |
| 0:09 | Straight to our campus | live |
| 0:14 | Carried in by hand | live, students unloading |
| 0:19 | Staff and students, together | still, Ken Burns push |
| 0:24 | From everyone at MySkills | still, Ken Burns pull |
| 0:29 | MySkills Transformation & Entrepreneurship Campus | still, Ken Burns push |
| 0:34 | Closing quote | card |
| 0:40 | End card | card |

The music bed's natural break at ~35s lands on the quote card.

## Design system

Palette and wordmark are lifted from the MySkills logo in the original end
card (navy `#1C3A93`, gold `#F2C744`, red `#D3222A`, blue `#2B57C4`).
Display type is Montserrat, supporting text Inter, and the closing quote is
set in Source Serif 4 Italic to echo the logo's tagline. All three are
SIL Open Font License; copies are in `edit/fonts/`.

Layout locks the text block to a fixed baseline (y=1180) so it does not jump
between cuts, while the media window stays optically centred at y=700 and
changes height to suit each source's aspect ratio.

## Rebuilding

Requires `ffmpeg` (with `--enable-libvidstab`), Python 3, Pillow and NumPy.

```sh
cd edit
./prep.sh /path/to/original.mp4   # crop, stabilise, pull stills and logo
python3 build_gfx.py              # brand graphics -> edit/gfx/
python3 render.py all             # nine sections -> edit/sections/
python3 finish.py                 # dissolves + audio mix -> repo root
```

`design.py` holds the palette, type scale, layout constants and every
graphic generator; edit copy there or in `build_gfx.py`.

## Notes

- **Music rights.** The audio is the bed that shipped with the original clip,
  most likely from a template library. Fine for social, but worth replacing
  with a licensed track before an event screening or website embed.
- **Resolution.** Everything is a 1.875× upscale from a 576px-wide source, so
  it holds at phone size but not projected. Re-running `prep.sh` against the
  original camera files would give a genuinely sharp master.
