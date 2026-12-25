#!/usr/bin/env python3
"""Reference whiteboard adapted from the supplied Clone Design Loop by J StaR Films / Takomi. Local only. Needs ffmpeg, ffprobe, numpy and Pillow.

  board.py make <video or image> [more] --out DIR [--moments 8]   pull the moments, write board.json
  board.py ours DIR <our video or image>                          add our frame beside each moment
  board.py render DIR                                             board.json -> board.html
  board.py check DIR                                              check notes and evidence; add --build for adaptation checks
"""
import argparse, html, json, shutil, subprocess, sys
from pathlib import Path
try:
    import numpy as np
    from PIL import Image
except ImportError as e:
    sys.exit(f"Missing Python package: {e.name}. Install both with: python3 -m pip install numpy Pillow")

VIDEO = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".gif"}
LEVELS = ("look", "move", "why")
FIELDS = ("job", "look", "move", "why", "remove")


def run(cmd):
    if not shutil.which(cmd[0]):
        sys.exit(f"{cmd[0]} is not installed. Install ffmpeg first. It includes ffprobe.")
    p = subprocess.run([str(c) for c in cmd], stdin=subprocess.DEVNULL, capture_output=True)
    if p.returncode:
        sys.exit(f"{cmd[0]} failed: {p.stderr.decode(errors='replace')[-600:]}")
    return p.stdout.decode()


def probe(f):
    streams = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height,avg_frame_rate", "-of", "json", f]))["streams"]
    if not streams:
        sys.exit(f"No video stream: {f}")
    s = streams[0]
    a, b = s["avg_frame_rate"].split("/")
    if not int(a) or not int(b):
        sys.exit(f"Unknown frame rate: {f}. Supply a constant-rate proxy.")
    return s["width"], s["height"], int(a) / int(b)


def motion(f, w, h):
    """Mean change of every frame against the one before it, on a small grey copy."""
    sw = 96
    sh = max(2, round(h * sw / w / 2) * 2)
    if not shutil.which("ffmpeg"):
        sys.exit("Install FFmpeg to inspect video.")
    # Keep one small grayscale batch in memory, even on long episodes.
    cmd = ["ffmpeg", "-v", "error", "-nostdin", "-i", f, "-map", "0:v:0",
           "-vf", f"scale={sw}:{sh},format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-"]
    changes = []
    previous = None
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        while raw := proc.stdout.read(sw * sh * 128):
            frames = np.frombuffer(raw, np.uint8).reshape(-1, sh, sw).astype(np.int16)
            if previous is None:
                previous = frames[:1]
            delta = np.diff(frames, axis=0, prepend=previous)
            changes.extend(np.abs(delta).mean(axis=(1, 2)))
            previous = frames[-1:].copy()
    if proc.returncode or not changes:
        sys.exit(f"Cannot decode video: {f}")
    return np.asarray(changes)


def segments(d, want):
    """Split at the biggest changes first, then halve the longest parts until there are enough."""
    n = len(d)
    gap, floor = max(3, int(n / (want * 2.5))), max(2.0, 2 * float(np.median(d)))
    cuts = [0]
    for i in np.argsort(-d):
        if len(cuts) >= want or d[i] < floor:
            break
        if all(abs(int(i) - c) >= gap for c in cuts) and n - i >= 3:
            cuts.append(int(i))
    while len(cuts) < want:
        cuts.sort()
        size, k = max((b - a, i) for i, (a, b) in enumerate(zip(cuts, cuts[1:] + [n])))
        if size < 8:
            break
        cuts.append(cuts[k] + size // 2)
    cuts.sort()
    return list(zip(cuts, cuts[1:] + [n]))


def still(f, frames, out, width):
    sel = "+".join(f"eq(n\\,{i})" for i in frames)
    vf = f"select='{sel}',scale={width}:-2" + (f",tile={len(frames)}x1" if len(frames) > 1 else "")
    run(["ffmpeg", "-v", "error", "-y", "-i", f, "-map", "0:v:0", "-vf", vf, "-frames:v", 1, "-q:v", 4, out])


def palette(img, k=5):
    im = Image.open(img).convert("RGB").resize((120, 120)).quantize(k)
    pal, total = im.getpalette(), 120 * 120
    return [["#%02x%02x%02x" % tuple(pal[i * 3:i * 3 + 3]), round(100 * c / total)]
            for c, i in sorted(im.getcolors(), reverse=True)]


def make(a):
    out = Path(a.out)
    if out.exists() and any(out.iterdir()):
        sys.exit(f"{out} is not empty. Use a new folder to preserve existing files.")
    (out / "img").mkdir(parents=True, exist_ok=True)
    refs, moments = [], []
    for r, f in enumerate(dict.fromkeys(Path(p).resolve(strict=True) for p in a.files), 1):
        rid = f"R{r}"
        if f.suffix.lower() in VIDEO:
            w, h, fps = probe(f)
            d = motion(f, w, h)
            refs.append(dict(id=rid, file=f.name, width=w, height=h, fps=round(fps, 3), frames=len(d)))
            for s, e in segments(d, a.moments):
                lo, hi = s + (e - s) // 5, max(s + (e - s) // 5 + 1, e - (e - s) // 5)
                at = lo + int(np.argmin(d[lo:hi]))
                name = f"{rid}_f{at}"
                still(f, [at], out / "img" / f"{name}.jpg", 640)
                strip = sorted({s, (s + e) // 2, e - 1})
                still(f, strip, out / "img" / f"{name}_s.jpg", 240)
                moments.append(dict(ref=rid, frame=at, start=s, end=e - 1, seconds=round((e - s) / fps, 2),
                                    change=round(float(d[s + 1:e].mean()) if e - s > 1 else 0, 2),
                                    img=f"img/{name}.jpg", strip=f"img/{name}_s.jpg",
                                    colours=palette(out / "img" / f"{name}.jpg"), **{k: "" for k in FIELDS}))
        else:
            im = Image.open(f).convert("RGB")
            refs.append(dict(id=rid, file=f.name, width=im.width, height=im.height))
            im.thumbnail((900, 900))
            im.save(out / "img" / f"{rid}.jpg", quality=85)
            moments.append(dict(ref=rid, img=f"img/{rid}.jpg", colours=palette(out / "img" / f"{rid}.jpg"),
                                **{k: "" for k in FIELDS}))
    board = dict(title="", feeling="", refs=refs, moments=moments,
                 rules=[dict(level=v, rule="", test="", seen_in=[]) for v in LEVELS],
                 ours=dict(idea="", still=""))
    for m in moments:
        m["ours"] = ""
        m["pile"] = ""
    save(out, board)
    render(out)
    print(f"{len(moments)} moments from {len(refs)} reference(s). Fill {out}/board.json, then: board.py check {out}")


def piles(b):
    """Moments of the same kind share one pile. One moment of the pile carries the three levels for all of it."""
    got = {}
    for i, m in enumerate(b["moments"], 1):
        got.setdefault(m.get("pile", "").strip().lower() or i, []).append((i, m))
    out = [(next((x for x in g if x[1].get("look", "").strip()), g[0]), g) for g in got.values()]
    return sorted(out, key=lambda x: -len({m["ref"] for _, m in x[1]}))


def ours(out, f):
    board, f = load(out), Path(f).resolve(strict=True)
    video = f.suffix.lower() in VIDEO
    n = len(motion(f, *probe(f)[:2])) if video else 0
    total = {r["id"]: r.get("frames") for r in board["refs"]}
    for i, m in enumerate(board["moments"]):
        name = f"img/ours_{i + 1}.jpg"
        if video:
            t = total.get(m["ref"]) or n
            frame = m.get("ours_frame", min(n - 1, round(m.get("frame", 0) * n / t)))
            if not isinstance(frame, int) or not 0 <= frame < n:
                sys.exit(f"Invalid ours_frame for moment {i + 1}")
            still(f, [frame], out / name, 640)
        else:
            im = Image.open(f).convert("RGB")
            im.thumbnail((900, 900))
            im.save(out / name, quality=85)
        m["ours_img"] = name
    save(out, board)
    render(out)
    print(f"Added our frame to {len(board['moments'])} moments.")


def check(out, build):
    b, bad, warn = load(out), [], []
    if not b.get("feeling", "").strip():
        bad.append("feeling: say what the viewer feels or knows at the end that they did not at the start")
    many = len(b["refs"]) > 1
    if many:
        for i, m in enumerate(b["moments"], 1):
            if not m.get("pile", "").strip():
                bad.append(f"moment {i}: no pile. Name the kind of moment it is, such as hook, big text or screen demo")
    for (i, m), group in piles(b):
        if many and m.get("pile", "").strip() and len({x["ref"] for _, x in group}) < 2:
            warn.append(f"pile '{m['pile']}' is in one reference only. That is one video, not the style")
        for key in FIELDS:
            if key == "move" and not any("frame" in item for _, item in group):
                continue
            if not m.get(key, "").strip():
                bad.append(f"moment {i}: missing {key}")
        if build and not m.get("ours", "").strip():
            bad.append(f"moment {i}: describe the adaptation or why to omit it")
    ids = {ref["id"] for ref in b["refs"]}
    rules = [r for r in b["rules"] if r.get("rule", "").strip()]
    if not rules:
        bad.append("Write a testable rule supported by the reference")
    for r in rules:
        seen = set(r.get("seen_in", []))
        if not seen or not seen <= ids or not r.get("test", "").strip() or r.get("level") not in LEVELS:
            bad.append(f"Rule needs a level, a test and valid reference IDs: {r['rule']}")
        elif len(seen) == 1:
            warn.append(f"Single-source observation: {r['rule']}")
    if build and not b["ours"].get("idea", "").strip():
        bad.append("Describe the proposed idea in ours.idea")
    if b["ours"].get("still") and not (out / b["ours"]["still"]).is_file():
        bad.append("Missing ours.still image")
    for w in warn:
        print("NOTE ", w)
    for x in bad:
        print("FAIL ", x)
    print("PASS" if not bad else f"NOT READY: {len(bad)} thing(s) to fix")
    return 1 if bad else 0


CSS = """
*{box-sizing:border-box}body{margin:0;background:#f6f3ea radial-gradient(#d9d3c1 1px,transparent 1px) 0 0/22px 22px;
color:#1b1a17;font:17px/1.45 Inter,-apple-system,"Helvetica Neue",sans-serif;padding:44px clamp(16px,4vw,56px)}
main{max-width:1640px;margin:auto}h1{font-size:clamp(30px,4vw,52px);line-height:1.05;margin:0 0 10px;letter-spacing:-.02em}
h2{font-size:28px;margin:52px 0 16px}.lead{font-size:21px;max-width:60ch;margin:0 0 30px}
.row{display:grid;grid-template-columns:minmax(200px,1.15fr) repeat(3,minmax(0,1fr)) minmax(180px,1fr);gap:16px;margin:0 0 22px;align-items:stretch}
.head{position:sticky;top:0;z-index:2;background:#f6f3ea;padding:12px 0;margin:0 0 6px;font-weight:700;font-size:20px}
.head small{display:block;font-weight:400;font-size:15px}.pic,.note{border-radius:10px;background:#fff;box-shadow:0 1px 2px #0002,0 8px 20px #0001;overflow:hidden}
.pic img{display:block;width:100%;height:auto;max-height:430px;object-fit:contain;background:#111}.pic p{margin:0;padding:10px 12px;font-size:15px}
.pic b{display:block;font-size:17px}.note{padding:16px;overflow-wrap:anywhere}.note p{margin:0 0 12px;font-size:clamp(17px,1.5vw,25px);line-height:1.35}.look{background:#dcebff}.move{background:#ffe3cc}.why{background:#fff0a8}
.sw{display:flex;height:22px;border-radius:5px;overflow:hidden;margin-top:12px}.sw i{display:block}.note .cut{border-top:1px solid #0003;padding-top:12px;font-size:clamp(16px,1.25vw,21px)}
.rules{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}.rules .note b{display:block;font-size:19px;line-height:1.25;margin:0 0 8px}
.same{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:8px}.pic .same img{max-height:90px}.empty{opacity:.45}@media(max-width:1000px){.head{display:none}.row{grid-template-columns:1fr 1fr}.row .pic:first-child{grid-column:1/-1}.note::before{content:attr(data-n);display:block;font-weight:700;margin-bottom:6px}}
@media(max-width:560px){.row{grid-template-columns:1fr}}
"""


def render(out):
    b, e = load(out), lambda t: html.escape(str(t if t is not None else ""))
    para = lambda t, hint: f"<p>{e(t)}</p>" if str(t or "").strip() else f'<p class="empty">{e(hint)}</p>'
    h = [f"<!DOCTYPE html><html lang='en'><meta charset='utf-8'><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'\"><meta name='viewport' content='width=device-width,initial-scale=1'>"
         f"<title>{e(b.get('title') or 'Whiteboard')}</title><style>{CSS}</style><main><h1>{e(b.get('title') or 'Whiteboard')}</h1>",
         f"<p class='lead'>{e(b.get('feeling'))}</p>",
         "<div class='row head'><div>The moment</div><div>1. Look<small>What is on screen</small></div><div>2. Move<small>How it gets there</small></div>"
         "<div>3. Why<small>What it does to the viewer</small></div><div>Ours<small>Same job, our content</small></div></div>"]
    h.append("<p>" + " · ".join(f"{e(r['id'])}: {e(r['file'])}" for r in b["refs"]) + "</p>")
    for (i, m), group in piles(b):
        when = f"Frames {m['start']} to {m['end']}, {m['seconds']} s" if "frame" in m else ""
        if m.get("pile", "").strip():
            when += (f" · {e(m['pile'])}: {len(group)} time(s), in {len({x['ref'] for _, x in group})} of {len(b['refs'])} references"
                    + "<span class='same'>" + "".join(f"<img src='{e(x['img'])}' title='{e(x['ref'])} frame {e(x.get('frame', 'still'))}' alt='Moment {n}, same pile' loading='lazy'>" for n, x in group if x is not m) + "</span>")
        strip = f"<img src='{e(m['strip'])}' alt='Start, middle and end of moment {i}' loading='lazy'>" if m.get("strip") else ""
        sw = "".join(f"<i style='background:{e(c)};flex:{max(p, 3)}' title='{e(c)} {e(p)}%'></i>" for c, p in m.get("colours", []))
        mine = f"<img src='{e(m['ours_img'])}' alt='Our version of moment {i}' loading='lazy'>" if m.get("ours_img") else ""
        gone = f"<p class='cut'><b>Take it out:</b> {e(m['remove'])}</p>" if m.get("remove") else ""
        h.append(f"<section class='row'><div class='pic'><img src='{e(m['img'])}' alt='Moment {i} of the reference' loading='lazy'>{strip}"
                 f"<p><b>{i}. {e(m.get('job') or 'What is its job?')}</b>{e(m['ref'])} {when}</p></div>"
                 f"<div class='note look' data-n='1. Look'>{para(m.get('look'), 'Layout, text, colour, texture, shape')}<div class='sw'>{sw}</div></div>"
                 f"<div class='note move' data-n='2. Move'>{para(m.get('move'), 'In, hold, out. Count the frames')}</div>"
                 f"<div class='note why' data-n='3. Why'>{para(m.get('why'), 'What does the viewer want to know now?')}{gone}</div>"
                 f"<div class='pic'>{mine}<p>{e(m.get('ours')) or '<span class=empty>Same job, our content</span>'}</p></div></section>")
    h.append("<h2>The rules</h2><div class='rules'>")
    for r in b["rules"]:
        if r.get("rule", "").strip():
            h.append(f"<div class='note {e(r['level'])}'><b>{e(r['rule'])}</b><p>Test: {e(r.get('test'))}</p><small>{e(', '.join(r.get('seen_in', [])))}</small></div>")
    h.append("</div>")
    if b["ours"].get("idea"):
        pic = f"<div class='pic' style='max-width:720px'><img src='{e(b['ours']['still'])}' alt='Our still of the hardest moment'></div>" if b["ours"].get("still") else ""
        h.append(f"<h2>Our idea</h2><p class='lead'>{e(b['ours']['idea'])}</p>{pic}")
    (out / "board.html").write_text("\n".join(h) + "</main></html>\n", encoding="utf-8")


def load(out):
    return json.loads((out / "board.json").read_text(encoding="utf-8"))


def save(out, b):
    (out / "board.json").write_text(json.dumps(b, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest="do", required=True)
    p = sp.add_parser("make"); p.add_argument("files", nargs="+"); p.add_argument("--out", required=True); p.add_argument("--moments", type=int, default=8)
    p = sp.add_parser("ours"); p.add_argument("dir"); p.add_argument("file")
    sp.add_parser("render").add_argument("dir")
    p = sp.add_parser("check")
    p.add_argument("dir")
    p.add_argument("--build", action="store_true")
    a = ap.parse_args()
    if a.do == "make":
        if a.moments < 1:
            ap.error("--moments must be positive")
        make(a)
    elif a.do == "ours":
        ours(Path(a.dir), a.file)
    elif a.do == "render":
        render(Path(a.dir)); print(f"{a.dir}/board.html")
    else:
        sys.exit(check(Path(a.dir), a.build))
