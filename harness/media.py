"""Local media steps: download fal outputs, then cut and mix the final video with ffmpeg.

Only paths that the harness makes and fixed arguments reach ffmpeg. No brief text and no model
output goes into a command. Child processes get a minimal environment (no keys).
"""

import os
import shutil
import subprocess
import urllib.parse
import urllib.request
from pathlib import Path

ALLOWED_HOSTS = ("fal.media", "fal.run", "fal.ai")
FFMPEG = shutil.which("ffmpeg") or "ffmpeg"
FFPROBE = shutil.which("ffprobe") or "ffprobe"
W, H, FPS = 1920, 1080, 24
FIT = f"scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2,setsar=1"
VF = f"{FIT},fps={FPS},format=yuv420p"
ENC = [
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
]
SILENCE = ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]


def _env() -> dict:
    return {
        k: os.environ[k]
        for k in ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP")
        if k in os.environ
    }


def _ffmpeg(args: list) -> None:
    subprocess.run(
        [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args],
        check=True,
        env=_env(),
        stdin=subprocess.DEVNULL,
    )


def _probe(path: Path, entries: list) -> str:
    out = subprocess.run(
        [FFPROBE, "-v", "error", *entries, "-of", "csv=p=0", str(path)],
        capture_output=True,
        text=True,
        env=_env(),
        stdin=subprocess.DEVNULL,
    )
    return out.stdout.strip()


def is_download_url(url: str) -> bool:
    parts = urllib.parse.urlparse(url)
    host = parts.hostname or ""
    return parts.scheme == "https" and any(
        host == h or host.endswith("." + h) for h in ALLOWED_HOSTS
    )


def download(url: str, dest: Path) -> Path:
    if not is_download_url(url):
        raise ValueError("refused a download from a host outside fal storage")
    with urllib.request.urlopen(url, timeout=300) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f)
    return dest


def has_audio(path: Path) -> bool:
    return bool(_probe(path, ["-select_streams", "a", "-show_entries", "stream=index"]))


def duration(path: Path) -> float:
    return float(_probe(path, ["-show_entries", "format=duration"]) or 0)


def normalize(clip: Path, out: Path) -> Path:
    """Same size, frame rate and audio format for every part, so the parts join without a re-encode."""
    audio = [] if has_audio(clip) else SILENCE
    _ffmpeg(["-i", str(clip), *audio, "-vf", VF, *ENC, "-shortest", str(out)])
    return out


def still(image: Path, out: Path, secs: float = 3.0) -> Path:
    """An end card: the still image held for a few seconds with a short fade in."""
    t = f"{secs:.2f}"
    _ffmpeg(
        [
            "-loop",
            "1",
            "-t",
            t,
            "-i",
            str(image),
            "-f",
            "lavfi",
            "-t",
            t,
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-vf",
            VF + ",fade=t=in:st=0:d=0.6",
            *ENC,
            "-shortest",
            str(out),
        ]
    )
    return out


def slow_push(image: Path, out: Path, seconds: int) -> Path:
    """Turn a key frame into a centered, silent push-in at the cut's format."""
    frames = seconds * FPS
    zoom = f"1+0.10*on/{max(1, frames - 1)}"
    filt = (
        f"{FIT},zoompan=z='{zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'"
        f":d={frames}:s={W}x{H}:fps={FPS},format=yuv420p"
    )
    _ffmpeg(
        [
            "-i",
            str(image),
            *SILENCE,
            "-vf",
            filt,
            *ENC,
            "-t",
            str(seconds),
            "-shortest",
            str(out),
        ]
    )
    return out


def copy_video(source: Path, out: Path) -> Path:
    """Publish an existing clip without recoding or taking away the source."""
    temp = out.with_suffix(".tmp")
    shutil.copyfile(source, temp)
    temp.replace(out)
    return out


def concat(parts: list, out: Path) -> Path:
    listing = out.with_suffix(".txt")
    listing.write_text(
        "".join(f"file '{p.resolve().as_posix()}'\n" for p in parts), encoding="utf-8"
    )
    _ffmpeg(["-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", str(out)])
    return out


def mix_music(video: Path, music: Path, out: Path, music_level: float = 0.6) -> Path:
    """Lay the music bed under the clips' own sound, with a fade in and a 2 s fade out."""
    d = duration(video)
    fade = max(0.0, d - 2.0)
    graph = (
        f"[1:a]atrim=0:{d:.2f},volume={music_level:.2f},afade=t=in:d=0.5,afade=t=out:st={fade:.2f}:d=2[m];"
        f"[0:a]volume=0.85[v];[v][m]amix=inputs=2:duration=first:normalize=0[a]"
    )
    _ffmpeg(
        [
            "-i",
            str(video),
            "-i",
            str(music),
            "-filter_complex",
            graph,
            "-map",
            "0:v",
            "-map",
            "[a]",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(out),
        ]
    )
    return out


PROXY_W, PROXY_H = 640, 360
# all proxies in one judge call together; base64 adds a third, so this stays well under the 20 MB body limit
PROXY_MAX_BYTES = 12_000_000


def proxy(video: Path, out: Path) -> Path:
    """A small copy of a video for a video judge: 640x360, about 600 kbps video, mono 64 kbps audio.
    Two full 1080p takes in one judge call can pass the 20 MB request limit of the judge's provider.
    Only the first video and audio streams are kept, with no metadata, chapters, subtitles or data,
    so nothing from the source can grow the file past the bitrate. The film itself is never replaced."""
    vf = f"scale={PROXY_W}:{PROXY_H}:force_original_aspect_ratio=decrease,pad={PROXY_W}:{PROXY_H}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p"
    _ffmpeg(
        [
            "-i",
            str(video),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-sn",
            "-dn",
            "-vf",
            vf,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-b:v",
            "600k",
            "-maxrate",
            "600k",
            "-bufsize",
            "1200k",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-ac",
            "1",
            "-movflags",
            "+faststart",
            str(out),
        ]
    )
    return out
