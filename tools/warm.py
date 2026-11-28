"""warm.py -> downloads/loads the whisper and rembg models so the first real call is fast."""
import os
import sys

from _common import emit, quiet_stdout

with quiet_stdout():
    import numpy as np

    status = {}
    try:
        import mlx_whisper
        from words import MLX_MODEL

        # 1s of silence is enough to pull the weights into the HF cache and compile kernels.
        mlx_whisper.transcribe(np.zeros(16000, dtype=np.float32), path_or_hf_repo=MLX_MODEL, verbose=None)
        status["whisper"] = MLX_MODEL
    except Exception as e:
        status["whisper"] = f"failed: {e!r}"
    try:
        from rembg import new_session
        from cutout import MODEL

        new_session(MODEL)
        status["rembg"] = MODEL
    except Exception as e:
        status["rembg"] = f"failed: {e!r}"
    try:
        import librosa  # noqa: F401  (first import compiles numba caches)

        librosa.beat.beat_track(y=np.zeros(22050, dtype=np.float32), sr=22050)
        status["librosa"] = "ok"
    except Exception as e:
        status["librosa"] = f"failed: {e!r}"
emit(status)
