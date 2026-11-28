"""Spend guard: the only module that loads the fal key, and the only way the harness calls fal.

Every call is checked against an allowlist. Each endpoint has a fixed set of allowed argument
names and a maximum price for the arguments sent. The call is refused before it is sent if it
would take the day ledger above the cap. The ledger books the maximum price of every admitted
call, in whole micro-dollars, so it can only over-count. One booking sends exactly one job:
the queue POST is made once, with no retry, and the job is sent from a frozen copy of the
arguments that were priced.

The key comes from FAL_KEY in the environment, else from the file named by FAL_ENV_FILE, else ./.env.
It is held in memory only: never printed, logged, written or put into os.environ. The SDK client
is private to this module.
"""

from decimal import ROUND_FLOOR, Decimal, localcontext
import json
import os
import re
import threading
import sys
import time
from pathlib import Path
from types import MappingProxyType
from urllib.parse import urlsplit

import httpx

CAP_USD = 175.0  # day ceiling for this harness. HARNESS_CAP_USD can only lower it.
LEDGER = Path(os.environ.get("HARNESS_LEDGER") or ".harness/spend.jsonl").resolve()
ROUTER_MAX_TOKENS = 16000  # output tokens, reasoning included; only the expand stage asks for more than 8000
# A router reserve covers one block of 8000 output tokens; a call books it once per block it may use.
# Check (OpenRouter list prices, 28 Nov 2026): the most expensive text model, Opus 5.5, costs 4 USD per
# 1M input and 20 USD per 1M output tokens. At most 25k input tokens (ROUTER_MAX_BYTES) and 16000
# output tokens cost 0.10 + 0.32 = 0.42 USD, under the 1.20 USD booked for 2 blocks of the 0.60 reserve.
ROUTER_RESERVE_TOKENS = 8000
ROUTER_MAX_BYTES = 25_000  # prompt + system prompt in UTF-8; a byte-level token is at least one byte, so at most 25k input tokens
VIDEO_MAX_SECONDS = 60  # total length of the videos in one video-judge call
MICRO = 1_000_000
QUEUE = "https://queue.fal.run/"  # fal hosts are fixed here: no environment override can redirect the key
CDN = "https://v3.fal.media"
TOKEN_URL = "https://rest.fal.ai/storage/auth/token?storage_type=fal-cdn-v3"
USER_AGENT = "no-slop-harness/1.0"
IMAGE = "fal-ai/nano-banana-pro"
IMAGE_EDIT = "fal-ai/nano-banana-pro/edit"

TEXT_MODELS = {
    "anthropic/claude-opus-5.5",
    "openai/gpt-6-sol",
    "google/gemini-3.8-flash",
    "google/gemini-2.5-flash",
    "google/gemini-4-neon",
}
MEDIA_MODELS = {"google/gemini-3.8-flash", "google/gemini-2.5-flash"}
WEB_SEARCH_MODEL = "google/gemini-3.8-flash"
WEB_SEARCH_OPTIONS = MappingProxyType(
    {"engine": "exa", "max_uses": 3, "max_results": 5, "max_characters": 2000}
)
WEB_SEARCH_RESERVE = 0.60
_KEY_FORM = re.compile(r"^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$")


class Refused(Exception):
    """The guard refused a call. Nothing was sent."""


def _only(a, allowed, endpoint):
    extra = set(a) - set(allowed)
    if extra:
        raise Refused(f"{endpoint}: arguments not allowed: {sorted(extra)}")


def _router(reserve, models, media_key=None, media_max=0, *, allow_search=False):
    allowed = {
        "model",
        "prompt",
        "system_prompt",
        "max_tokens",
        "temperature",
        "reasoning",
    } | ({media_key} if media_key else set())
    search_keys = {"enable_web_search", "web_search_options"}
    if allow_search:
        allowed |= search_keys

    def price(a):
        _only(a, allowed, "router")
        mt = a.get("max_tokens")
        if type(mt) is not int or not 0 < mt <= ROUTER_MAX_TOKENS:
            raise Refused(
                f"router calls need max_tokens between 1 and {ROUTER_MAX_TOKENS}"
            )
        if type(a.get("reasoning", False)) is not bool:
            raise Refused("reasoning must be true or false")
        model = a.get("model")
        if not isinstance(model, str) or model not in models:
            raise Refused("router model not on the allowlist")
        search = bool(search_keys & a.keys())
        if search:
            options = a.get("web_search_options")
            if (
                model != WEB_SEARCH_MODEL
                or a.get("enable_web_search") is not True
                or not isinstance(options, dict)
                or options != WEB_SEARCH_OPTIONS
                or any(
                    type(options[k]) is not type(v)
                    for k, v in WEB_SEARCH_OPTIONS.items()
                )
            ):
                raise Refused(
                    "router web search needs the approved model and Exa options"
                )
        size = len(str(a.get("prompt", "")).encode("utf-8")) + len(
            str(a.get("system_prompt", "")).encode("utf-8")
        )
        if size > ROUTER_MAX_BYTES:
            raise Refused(f"router prompt is longer than {ROUTER_MAX_BYTES} bytes")
        if media_key:
            media = a.get(media_key, [])
            if not isinstance(media, list) or not 1 <= len(media) <= media_max:
                raise Refused(f"{media_key} needs 1 to {media_max} items")
            if media_key == "video_urls":
                with _lock:
                    secs = [_video_seconds.get(u) for u in media]
                if None in secs or sum(secs) > VIDEO_MAX_SECONDS:
                    raise Refused(
                        f"video_urls must be registered videos of at most {VIDEO_MAX_SECONDS} s in total"
                    )
        blocks = -(-mt // ROUTER_RESERVE_TOKENS)  # 1 up to 8000 tokens, 2 up to 16000
        return reserve * blocks + (WEB_SEARCH_RESERVE if search else 0)

    return price


def _nano_banana(a, *, edit=False):
    allowed = {
        "prompt",
        "num_images",
        "aspect_ratio",
        "resolution",
        "output_format",
        "seed",
        "limit_generations",
        "enable_web_search",
    }
    if edit:
        allowed.add("image_urls")
    _only(a, allowed, IMAGE_EDIT if edit else IMAGE)
    n = a.get("num_images", 1)
    if type(n) is not int or not 1 <= n <= 4:
        raise Refused("num_images must be 1 to 4")
    if a.get("resolution", "1K") not in ("1K", "2K"):
        raise Refused("resolution must be 1K or 2K")
    if a.get("limit_generations", True) is not True:
        raise Refused("limit_generations must stay on")
    search = "enable_web_search" in a
    if search and a["enable_web_search"] is not True:
        raise Refused("enable_web_search must be true when supplied")
    if edit:
        urls = a.get("image_urls")
        if not isinstance(urls, list) or not 1 <= len(urls) <= 2:
            raise Refused("image edit needs one or two reference URLs")
        with _lock:
            if any(not isinstance(url, str) or url not in _image_urls for url in urls):
                raise Refused(
                    "image edit references must come from image results in this process"
                )
    return (0.15 + (0.015 if search else 0)) * n


def _nano_banana_edit(a):
    return _nano_banana(a, edit=True)


def _veo_fast(image: bool):
    allowed = {
        "prompt",
        "aspect_ratio",
        "duration",
        "negative_prompt",
        "resolution",
        "generate_audio",
        "seed",
    } | ({"image_url"} if image else set())

    def price(a):
        _only(a, allowed, "veo3.1 fast")
        secs = {"4s": 4, "6s": 6, "8s": 8}.get(a.get("duration", "8s"))
        if secs is None or a.get("resolution", "720p") not in ("720p", "1080p"):
            raise Refused(
                "veo fast: duration 4s, 6s or 8s and resolution 720p or 1080p only"
            )
        audio = a.get("generate_audio", True)
        if type(audio) is not bool:
            raise Refused("generate_audio must be true or false")
        return secs * (0.15 if audio else 0.10)

    return price


def _lyria(a):
    _only(a, {"prompt"}, "lyria3 pro")
    return 0.08


PRICES = {
    "openrouter/router": _router(0.60, TEXT_MODELS, allow_search=True),
    "openrouter/router/vision": _router(0.20, MEDIA_MODELS, "image_urls", 2),
    "openrouter/router/video": _router(0.40, MEDIA_MODELS, "video_urls", 2),
    IMAGE: _nano_banana,
    IMAGE_EDIT: _nano_banana_edit,
    "fal-ai/veo3.1/fast/image-to-video": _veo_fast(image=True),
    "fal-ai/veo3.1/fast": _veo_fast(image=False),
    "fal-ai/lyria3/pro": _lyria,
}

_lock = threading.Lock()
_key = None
_video_seconds = {}
_image_urls = set()


def _cap_decimal() -> Decimal:
    """The cap as an exact decimal, parsed from the environment string itself (no float step).
    An over-long or unreadable value fails closed (cap 0) or falls back to the ceiling."""
    ceiling = Decimal(str(CAP_USD))
    raw = os.environ.get("HARNESS_CAP_USD", str(CAP_USD)).strip()
    if len(raw) > 24:
        return Decimal(0)
    try:
        lower = Decimal(raw)
    except ArithmeticError:
        return ceiling
    if not lower.is_finite():
        return ceiling
    return max(Decimal(0), min(ceiling, lower))


def _cap_micro() -> int:
    with localcontext() as ctx:
        ctx.prec = 80
        return int((_cap_decimal() * MICRO).to_integral_value(rounding=ROUND_FLOOR))


def cap() -> float:
    return float(_cap_decimal())


def _micro(usd: float) -> int:
    """Whole micro-dollars, rounded up, so a booking never under-counts."""
    return -(-round(usd * MICRO * 1000) // 1000)


def _load_key() -> str:
    key = os.environ.get("FAL_KEY", "").strip()
    if not key:
        path = Path(os.environ.get("FAL_ENV_FILE") or ".env")
        found = []
        if path.is_file():
            for line in path.read_text(encoding="utf-8-sig").splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    name, value = (s.strip() for s in line.split("=", 1))
                    if name == "FAL_KEY" and value:
                        found.append(value.strip("\"'"))
        if len(found) != 1:
            raise SystemExit(
                "FAL_KEY not found (or set more than once) in the environment, FAL_ENV_FILE or ./.env"
            )
        key = found[0]
    if not _KEY_FORM.match(key):
        raise SystemExit("FAL_KEY is not in id:secret form")
    return key


def _get_key() -> str:
    global _key
    with _lock:
        if _key is None:
            _key = _load_key()
        return _key


def _http() -> httpx.Client:
    """A key-bearing client for the fal queue only: no retries, no redirects."""
    return httpx.Client(
        timeout=120.0,
        follow_redirects=False,
        trust_env=False,
        headers={"Authorization": f"Key {_get_key()}", "User-Agent": USER_AGENT},
    )


class _FileLock:
    """Cross-process lock for the ledger: an exclusive lock file. It is never broken by age:
    if a harness process dies while it holds the lock, the next call is refused until a person
    deletes the lock file."""

    def __init__(self, path: Path):
        self.path = path

    def __enter__(self):
        deadline = time.time() + 30
        while True:
            try:
                os.close(os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
                return self
            except FileExistsError:
                if time.time() > deadline:
                    raise Refused(
                        f"ledger lock is held: if no harness is running, delete {self.path.name}"
                    ) from None
                time.sleep(0.05)

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)


def _lock_path() -> Path:
    name = LEDGER.name.lower()
    if name.endswith(".lock") or name != name.rstrip(". "):
        raise Refused("the ledger file name must not end in .lock")
    return LEDGER.with_name(LEDGER.name + ".lock")


def _spent_micro() -> int:
    if not LEDGER.is_file():
        return 0
    total = 0
    for line in LEDGER.read_text(encoding="utf-8").splitlines():
        if line.strip():
            total += int(json.loads(line)["max_micro_usd"])
    return total


def spent() -> float:
    return _spent_micro() / MICRO


def admit(endpoint: str, arguments: dict, run_id: str) -> float:
    """Book the maximum price of one call, or raise Refused. Returns the booked amount in USD."""
    if endpoint not in PRICES:
        raise Refused(f"endpoint not on the allowlist: {endpoint}")
    if not isinstance(arguments, dict):
        raise Refused("arguments must be a dict")
    price = _micro(float(PRICES[endpoint](arguments)))
    LEDGER.parent.mkdir(parents=True, exist_ok=True)
    with _lock, _FileLock(_lock_path()):
        limit = _cap_micro()
        projected = _spent_micro() + price
        if projected > limit:
            raise Refused(
                f"cap: projected {projected / MICRO:.2f} USD is above {limit / MICRO:.2f} USD"
            )
        with LEDGER.open("a", encoding="utf-8") as f:
            f.write(
                json.dumps(
                    {
                        "t": time.time(),
                        "endpoint": endpoint,
                        "run": run_id,
                        "max_micro_usd": price,
                    }
                )
                + "\n"
            )
            f.flush()
            os.fsync(f.fileno())
    return price / MICRO


def image_result_urls(result):
    """Extract distinct HTTPS image URLs in the order returned by a model."""
    images = result.get("images") if isinstance(result, dict) else None
    if not isinstance(images, list):
        return []
    urls = {}
    for image in images:
        url = image.get("url") if isinstance(image, dict) else None
        if not isinstance(url, str) or any(c.isspace() for c in url):
            continue
        try:
            parts = urlsplit(url)
            if parts.scheme == "https" and parts.hostname and parts.username is None:
                urls[url] = None
        except ValueError:
            continue
    return list(urls)


def register_video(url: str, seconds: float) -> None:
    """Record the measured length of a video the harness made, so a video judge call can be priced."""
    if not isinstance(url, str) or not 0 < float(seconds) <= VIDEO_MAX_SECONDS:
        raise Refused(f"only videos of at most {VIDEO_MAX_SECONDS} s can be registered")
    with _lock:
        _video_seconds[url] = float(seconds)


def _redact(text: str) -> str:
    """Remove the key and both of its halves from text. Always redact before cutting text short."""
    if _key:
        for part in (_key, *_key.split(":")):
            text = text.replace(part, "[redacted]")
    return text


def _clean(exc: Exception) -> str:
    """An error message with the key removed."""
    return _redact(f"{type(exc).__name__}: {exc}")[:400]


QUEUE_STATES = ("IN_QUEUE", "IN_PROGRESS", "COMPLETED")


def _queue_state(st: dict) -> tuple:
    """(status, queue position) from a status answer: a known status or None, an int or None.
    Nothing else from the answer reaches the log."""
    status, pos = st.get("status"), st.get("queue_position")
    return (
        next((s for s in QUEUE_STATES if s == status), None),
        pos if type(pos) is int else None,
    )


def _log_queue(endpoint: str, state: tuple, seconds: float) -> None:
    """One stderr line per queue state change. Never raises: a log failure must not stop a booked job."""
    if state[0] is None:
        return
    try:
        print(
            f"[fal] {endpoint} {state[0]} queue={state[1]} t={seconds:.0f}s",
            file=sys.stderr,
            flush=True,
        )
    except Exception:
        pass


def _send(
    endpoint: str, arguments: dict, timeout: float, *, deadline: float | None = None
) -> dict:
    """Submit one queue job with a single POST (never retried), then poll with GETs for the result.
    The key is only sent to the fixed fal queue host."""
    bounded = deadline is not None
    started = time.monotonic()
    if deadline is None:
        deadline = started + timeout

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError(f"job did not finish in {timeout:.0f} s")
        return seconds

    def request_options():
        return {"timeout": min(120.0, remaining())} if bounded else {}

    def pause():
        time.sleep(min(2.0, remaining()) if bounded else 2.0)

    try:
        with _http() as http:
            resp = http.post(QUEUE + endpoint, json=arguments, **request_options())
            if resp.status_code >= 400:
                raise RuntimeError(
                    f"submit HTTP {resp.status_code}: {_redact(resp.text)[:300]}"
                )
            data = resp.json()
            status_url, response_url = data["status_url"], data["response_url"]
            if not (status_url.startswith(QUEUE) and response_url.startswith(QUEUE)):
                raise RuntimeError(
                    "the queue answered with a URL outside the queue host"
                )
            if not bounded:
                started = time.monotonic()
                deadline = started + timeout
            last_state = None
            while True:
                remaining()
                try:
                    r = http.get(status_url, **request_options())
                    st = r.json() if r.status_code < 400 else {}
                    if not isinstance(st, dict):
                        st = {}
                    state = _queue_state(st)
                    if state != last_state:
                        _log_queue(endpoint, state, time.monotonic() - started)
                        last_state = state
                    if st.get("status") == "COMPLETED":
                        break
                except (httpx.TransportError, ValueError):
                    pass  # a status GET cannot start a job; try again
                pause()
            for _ in range(5):
                try:
                    r = http.get(response_url, **request_options())
                    break
                except httpx.TransportError:
                    pause()
            else:
                raise RuntimeError("could not fetch the result")
            if r.status_code >= 400:
                raise RuntimeError(
                    f"result HTTP {r.status_code}: {_redact(r.text)[:300]}"
                )
            return r.json()
    except Exception as exc:
        if bounded and isinstance(exc, (TimeoutError, httpx.TimeoutException)):
            raise TimeoutError("web search timed out") from None
        raise RuntimeError(f"fal job failed: {_clean(exc)}") from None


def call(
    endpoint: str,
    arguments: dict,
    run_id: str,
    timeout: float = 900.0,
    *,
    deadline: float | None = None,
) -> dict:
    """The one paid-call path: freeze the arguments, admit them, then send that same frozen copy."""
    started = time.monotonic()
    try:
        frozen = json.loads(
            json.dumps(arguments)
        )  # plain JSON types: what is priced is what is sent
    except (TypeError, ValueError):
        raise Refused("arguments must be plain JSON") from None
    if endpoint in (IMAGE, IMAGE_EDIT):
        if not isinstance(frozen, dict):
            raise Refused("arguments must be a dict")
        frozen["limit_generations"] = True
    search_deadline = None
    if (
        endpoint == "openrouter/router"
        and isinstance(frozen, dict)
        and frozen.get("enable_web_search") is True
    ):
        search_deadline = started + timeout
        if deadline is not None:
            search_deadline = min(search_deadline, deadline)
        if time.monotonic() >= search_deadline:
            raise TimeoutError("web search deadline expired before admission")
    admit(endpoint, frozen, run_id)
    if search_deadline is None:
        result = _send(endpoint, frozen, timeout)
        if endpoint in (IMAGE, IMAGE_EDIT):
            urls = image_result_urls(result)
            with _lock:
                _image_urls.update(urls)
        return result
    if time.monotonic() >= search_deadline:
        raise TimeoutError("web search deadline expired before submission")
    return _send(endpoint, frozen, timeout, deadline=search_deadline)


def upload(path: Path) -> str:
    """Upload a local file the harness made to fal storage (no model call) and return its URL.
    The key goes only to the fixed fal token host; the file goes to the fixed CDN with the
    short-lived CDN token. One attempt, no fallback host."""
    path = Path(path)
    ctype = {".mp4": "video/mp4", ".png": "image/png", ".wav": "audio/wav"}.get(
        path.suffix.lower()
    )
    if ctype is None:
        raise Refused("upload: only .mp4, .png or .wav files")
    try:
        with _http() as http:
            t = http.post(TOKEN_URL, json={})
        if t.status_code >= 400:
            raise RuntimeError(f"token HTTP {t.status_code}")
        tok = t.json()
        headers = {
            "Authorization": f"{tok['token_type']} {tok['token']}",
            "User-Agent": USER_AGENT,
            "Content-Type": ctype,
            "X-Fal-File-Name": path.name,
        }
        with httpx.Client(
            timeout=300.0, follow_redirects=False, trust_env=False
        ) as http:
            resp = http.post(
                CDN + "/files/upload", content=path.read_bytes(), headers=headers
            )
        if resp.status_code >= 400:
            raise RuntimeError(f"upload HTTP {resp.status_code}")
        return resp.json()["access_url"]
    except Exception as exc:
        raise RuntimeError(f"upload failed: {_clean(exc)}") from None
