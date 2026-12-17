#!/usr/bin/env python3
"""Build the Walkitecture show-and-tell reel: camera clip on top, slides on the bottom.

Usage: python3 compose.py CAMERA_CLIP.mp4 [OUT.mp4]

The camera clip is split into 8 parts at its 7 longest pauses (one script line per slide).
Override the cut points with CUTS="5.2,10.8,..." (7 times in seconds) if a cut lands wrong.
CROPY=0.7 moves the top-half crop lower (0 = top of the frame, 1 = bottom; default 0.35).
Needs ffmpeg and ffprobe on PATH.
"""
import os, re, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
M = lambda name: os.path.join(HERE, "media", name)
W, H, FPS = 1080, 960, 30


def run(cmd):
    subprocess.run(cmd, check=True)


def duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                          "-of", "csv=p=0", path], capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def find_cuts(cam, total):
    if os.environ.get("CUTS"):
        return sorted(float(x) for x in os.environ["CUTS"].split(","))
    log = subprocess.run(["ffmpeg", "-hide_banner", "-i", cam, "-vn", "-af",
                          "highpass=f=150,lowpass=f=4000,silencedetect=noise=-38dB:d=0.4", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    starts = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", log)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", log)]
    gaps = [(e - s, (s + e) / 2) for s, e in zip(starts, ends) if s > 1.5 and e < total - 1.5]
    gaps.sort(reverse=True)
    cuts = []
    for _, mid in gaps:  # longest pauses first, keep them at least 2 s apart
        if all(abs(mid - c) >= 2.0 for c in cuts):
            cuts.append(mid)
        if len(cuts) == 7:
            break
    while len(cuts) < 7:  # not enough pauses: split the longest part in half
        pts = [0.0] + sorted(cuts) + [total]
        a, b = max(zip(pts, pts[1:]), key=lambda p: p[1] - p[0])
        cuts.append((a + b) / 2)
    return sorted(cuts)


def segment(i, dur, out):
    """Render bottom-half slide i (1..8) for dur seconds."""
    base = ["-loop", "1", "-framerate", str(FPS), "-t", f"{dur:.3f}", "-i", M(f"s{i}.png")]
    tail = ["-t", f"{dur:.3f}", "-r", str(FPS), "-pix_fmt", "yuv420p", "-c:v", "libx264",
            "-preset", "veryfast", "-crf", "20", "-an", out]
    fade = f"fade=in:st=0:d=0.25"
    if i in (3, 4):  # demo screen recording, played at 2x
        clip = {3: ("gif-dwg-to-3D-conversion.mp4", 0), 4: ("walkitecture-demo.mp4", 4)}[i]
        inp = ["-stream_loop", "-1", "-ss", str(clip[1]), "-i", M(clip[0])]
        fc = (f"[1:v]setpts=PTS/2,fps={FPS}[v];[0:v][v]overlay=x=139:y=380:shortest=1,{fade}[o]")
        run(["ffmpeg", "-v", "error", "-y", *base, *inp, "-filter_complex", fc, "-map", "[o]", *tail])
    elif i == 5:  # VR screenshot, then MR screenshot
        half = dur / 2
        fc = (f"[0:v][1:v]overlay=80:380:enable='lt(t,{half:.3f})'[a];"
              f"[a][2:v]overlay=80:380:enable='gte(t,{half:.3f})',{fade}[o]")
        run(["ffmpeg", "-v", "error", "-y", *base, "-i", M("pico-2-vr.png"), "-i", M("pico-3-mr.png"),
             "-filter_complex", fc, "-map", "[o]", *tail])
    elif i in (6, 7):
        img = {6: "pico-4-webspatial.png", 7: "pico-1-browser.png"}[i]
        fc = f"[0:v][1:v]overlay=80:400,{fade}[o]"
        run(["ffmpeg", "-v", "error", "-y", *base, "-i", M(img), "-filter_complex", fc, "-map", "[o]", *tail])
    else:
        run(["ffmpeg", "-v", "error", "-y", *base, "-vf", fade, *tail])


def main():
    cam = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(cam)),
                                                             "walkitecture-pico-reel.mp4")
    total = duration(cam)
    cuts = find_cuts(cam, total)
    pts = [0.0] + cuts + [total]
    durs = [b - a for a, b in zip(pts, pts[1:])]
    print("Slide changes at:", ", ".join(f"{c:.1f}s" for c in cuts), f"(clip is {total:.1f}s)")
    with tempfile.TemporaryDirectory() as tmp:
        parts = []
        for i, d in enumerate(durs, 1):
            p = os.path.join(tmp, f"seg{i}.mp4")
            segment(i, d, p)
            parts.append(p)
        lst = os.path.join(tmp, "list.txt")
        with open(lst, "w") as f:
            f.writelines(f"file '{p}'\n" for p in parts)
        bottom = os.path.join(tmp, "bottom.mp4")
        run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", bottom])
        # Top: cover 1080x960 from the camera, keep the upper-middle (where a face usually is).
        top = (f"[0:v]scale={W}:{H}:force_original_aspect_ratio=increase,"
               f"crop={W}:{H}:(iw-{W})/2:(ih-{H})*{float(os.environ.get('CROPY', 0.35))},fps={FPS},setsar=1[t]")
        fc = f"{top};[t][1:v]vstack=inputs=2,format=yuv420p[v]"
        run(["ffmpeg", "-v", "error", "-y", "-i", cam, "-i", bottom, "-filter_complex", fc,
             "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
             "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-t", f"{total:.3f}", out])
    print("Wrote", out)


if __name__ == "__main__":
    main()
