"""video.py — record a <=3 min demo video of the dashboard + agent run.
Saves webm, then converts to mp4 with ffmpeg.
Run with the venv python: /tmp/shot-venv/bin/python scripts/video.py"""
import subprocess
from pathlib import Path
from patchright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
CHROME = "/home/hatch/turnstile-route/browsers/chrome-linux64/chrome"
VID_DIR = ROOT / "screenshots" / "video"
VID_DIR.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = browser.new_context(
        viewport={"width": 1440, "height": 900},
        record_video_dir=str(VID_DIR),
        record_video_size={"width": 1440, "height": 900},
    )
    page = ctx.new_page()
    page.goto("file://" + str(ROOT / "index.html"))
    page.wait_for_timeout(2500)
    # Guided tour: header -> KPIs/verdicts -> WATCH memos -> AVOID memos -> flags/method
    stops = [
        (None, 4000),
        ("#kpis", 5000),
        ("#verdicts", 4000),
        ("#watch", 7000),
        ("#avoid", 7000),
        ("#flags", 5000),
        ("#method", 6000),
    ]
    for sel, ms in stops:
        if sel is None:
            page.evaluate("window.scrollTo(0,0)")
        else:
            page.evaluate(f"window.scrollTo(0, document.querySelector('{sel}').offsetTop - 10)")
        page.wait_for_timeout(ms)
    page.evaluate("window.scrollTo(0,0)")
    page.wait_for_timeout(2000)
    ctx.close()
    browser.close()

webms = sorted(VID_DIR.glob("*.webm"))
print("recorded:", webms)
if webms:
    src = webms[-1]
    out = ROOT / "screenshots" / "demo.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(src), "-c:v", "libx264", "-pix_fmt", "yuv420p",
         "-movflags", "+faststart", str(out)],
        check=True, capture_output=True,
    )
    print("wrote", out, f"({out.stat().st_size/1e6:.1f} MB)")
