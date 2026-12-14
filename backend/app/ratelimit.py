"""Simple in-memory rate limits against password guessing and spam.

Counts are kept per server process (fine for one API server; use Redis if you ever run several).
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request

_hits: dict[str, deque[float]] = defaultdict(deque)
_lock = threading.Lock()
# Recent security events for the owner's Security monitor: (wall-clock time, kind, who).
_events: deque[tuple[float, str, str]] = deque(maxlen=500)


def note(kind: str, who: str) -> None:
    """Remember a security event, e.g. a wrong password or a blocked flood of requests."""
    _events.append((time.time(), kind, who))


def recent_events(seconds: int = 3600) -> list[tuple[float, str, str]]:
    since = time.time() - seconds
    return [e for e in list(_events) if e[0] >= since]


def client_ip(request: Request) -> str:
    """The visitor's real address. On Render, Cloudflare sits in front and sets True-Client-IP / CF-Connecting-IP,
    which a visitor can't fake. X-Forwarded-For is NOT used: Render only appends to it, so anyone could
    send their own value and dodge the per-address limits."""
    for h in ("true-client-ip", "cf-connecting-ip"):
        v = (request.headers.get(h) or "").strip()
        if v:
            return v[:64]
    return request.client.host if request.client else "unknown"


def hit(key: str, limit: int, window_s: int, quiet: bool = False) -> None:
    """Count one attempt for ``key``; refuse with 429 once ``limit`` attempts fall inside ``window_s``."""
    now = time.monotonic()
    with _lock:
        q = _hits[key]
        while q and q[0] <= now - window_s:
            q.popleft()
        if len(q) >= limit:
            if not quiet:
                note("blocked", key)
            wait = int(q[0] + window_s - now) + 1
            raise HTTPException(429, f"too many attempts, please try again in {max(1, wait // 60) if wait >= 60 else wait}"
                                     f" {'minutes' if wait >= 60 else 'seconds'}")
        q.append(now)
        if len(_hits) > 50_000:  # keep memory bounded
            for k in [k for k, v in _hits.items() if not v][:10_000]:
                _hits.pop(k, None)


def clear(key: str) -> None:
    with _lock:
        _hits.pop(key, None)


def limit(name: str, limit_: int, window_s: int):
    """FastAPI dependency: at most ``limit_`` requests per IP per ``window_s`` seconds for this endpoint."""

    def dep(request: Request) -> None:
        hit(f"{name}:{client_ip(request)}", limit_, window_s)

    return dep


def reset_all() -> None:
    """Tests: start each test with clean counters."""
    with _lock:
        _hits.clear()
        _events.clear()
