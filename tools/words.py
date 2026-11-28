"""words.py <audio_or_video> -> JSON [{"text","start","end"}] word timestamps in seconds.

mlx-whisper (Apple Silicon GPU) first, faster-whisper int8 CPU as fallback.
Env: WHISPER_MODEL (mlx HF repo), FW_MODEL (faster-whisper size).
"""
import os
import subprocess
import sys
import tempfile

from _common import emit, fail, quiet_stdout

MLX_MODEL = os.environ.get("WHISPER_MODEL", "mlx-community/whisper-small.en-mlx")
FW_MODEL = os.environ.get("FW_MODEL", "small.en")


def to_wav(src: str, dst: str) -> None:
    subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", src, "-vn", "-ac", "1", "-ar", "16000", dst],
        check=True,
    )


def clean(words):
    out = []
    for w in words:
        text = str(w["text"]).strip()
        if not text:
            continue
        out.append({"text": text, "start": round(float(w["start"]), 3), "end": round(float(w["end"]), 3)})
    return out


def via_mlx(wav: str):
    import mlx_whisper

    res = mlx_whisper.transcribe(
        wav, path_or_hf_repo=MLX_MODEL, word_timestamps=True, language="en", verbose=None,
        condition_on_previous_text=False,
    )
    words = []
    for seg in res.get("segments", []):
        for w in seg.get("words", []) or []:
            words.append({"text": w["word"], "start": w["start"], "end": w["end"]})
    return clean(words)


def via_faster_whisper(wav: str):
    from faster_whisper import WhisperModel

    model = WhisperModel(FW_MODEL, device="cpu", compute_type="int8")
    segments, _ = model.transcribe(wav, word_timestamps=True, language="en", vad_filter=False)
    words = []
    for seg in segments:
        for w in seg.words or []:
            words.append({"text": w.word, "start": w.start, "end": w.end})
    return clean(words)


def main():
    if len(sys.argv) < 2:
        fail("usage: words.py <audio_or_video_file>", 2)
    src = sys.argv[1]
    if not os.path.isfile(src):
        fail(f"no such file: {src}", 2)
    with tempfile.TemporaryDirectory() as tmp, quiet_stdout():
        wav = os.path.join(tmp, "a.wav")
        try:
            to_wav(src, wav)
        except Exception as e:  # no audio stream, bad file
            fail(f"ffmpeg audio extract failed: {e}")
        try:
            words = via_mlx(wav)
        except Exception as e:
            sys.stderr.write(f"warn: mlx-whisper failed ({e!r}); falling back to faster-whisper\n")
            words = via_faster_whisper(wav)
    emit(words)


if __name__ == "__main__":
    main()
