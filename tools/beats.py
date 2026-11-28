"""beats.py <audio_or_video> -> JSON {"bpm", "beats": [s...], "onsets": [s...]} via librosa."""
import os
import subprocess
import sys
import tempfile

from _common import emit, fail, quiet_stdout


def main():
    if len(sys.argv) < 2:
        fail("usage: beats.py <audio_file>", 2)
    src = sys.argv[1]
    if not os.path.isfile(src):
        fail(f"no such file: {src}", 2)
    with tempfile.TemporaryDirectory() as tmp, quiet_stdout():
        import librosa
        import numpy as np

        wav = os.path.join(tmp, "a.wav")
        # Decode with ffmpeg so mp4/m4a/mp3 all work the same way.
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", src, "-vn", "-ac", "1", "-ar", "22050", wav],
            check=True,
        )
        y, sr = librosa.load(wav, sr=22050, mono=True)
        if y.size == 0:
            emit({"bpm": 0, "beats": [], "onsets": []})
            return
        tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
        beats = librosa.frames_to_time(beat_frames, sr=sr)
        onsets = librosa.onset.onset_detect(y=y, sr=sr, units="time")
        bpm = float(np.atleast_1d(tempo)[0])
        # librosa's tempo is quantised to tempogram bins (120 reads as 117.45); the median
        # beat-to-beat interval is closer to the real grid when there are enough beats.
        if len(beats) >= 4:
            # Frame quantisation (~23 ms) makes single intervals jitter, so average the
            # intervals that sit near the median (drops skipped or doubled beats).
            d = np.diff(beats)
            med = float(np.median(d))
            near = d[np.abs(d - med) < 0.25 * med]
            ibi = float(near.mean()) if near.size else med
            if ibi > 0:
                bpm = 60.0 / ibi
    emit({
        "bpm": round(bpm, 2),
        "beats": [round(float(t), 3) for t in beats],
        "onsets": [round(float(t), 3) for t in onsets],
    })


if __name__ == "__main__":
    main()
