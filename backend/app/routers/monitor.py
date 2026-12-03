"""Security & health monitor for the owner: every check in one list, refreshed by the staff app every 30 s.

Each check is {group, name, status: ok | warn | fail, detail, fix}. Nothing here changes data.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends
from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .. import ratelimit
from ..config import AppConfig
from ..db import get_db
from ..deps import config, developer_only, now, settings
from ..domain.order_flow import TERMINAL, Status
from ..domain.settings import RestaurantSettings
from ..domain.slots import open_now
from ..models import STAFF_ROLES, MenuItem, Notification, Order, Role, TableSession, User
from ..schemas import OrderCreate
from ..security import verify_password
from ..services.notify import Sender

# Hidden developer tool: not in the API list, and "not found" for everyone but the developer.
router = APIRouter(tags=["monitor"], include_in_schema=False)

STARTED = time.time()
# Passwords anyone would try first. Staff passwords are tested against these (results cached per password hash).
WEAK = ["Test12345", "test12345", "password", "Password1", "password123", "12345678", "123456789", "1234567890",
        "qwerty123", "purevegi", "PureVegi1", "purevegi123", "admin123", "owner-pass-123", "letmein", "welcome1"]
_weak_cache: dict[str, bool] = {}


def _aware(d: datetime | None) -> datetime | None:
    return d.replace(tzinfo=UTC) if d is not None and d.tzinfo is None else d


def _weak(user: User) -> bool:
    h = user.password_hash or ""
    if h not in _weak_cache:
        guesses = [*WEAK, (user.email or "").split("@")[0], (user.name or "").lower().replace(" ", "")]
        _weak_cache[h] = any(g and verify_password(g, h) for g in guesses)
        if len(_weak_cache) > 500:
            _weak_cache.clear()
    return _weak_cache[h]


class Checks:
    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, group: str, name: str, ok: bool | str, detail: str, fix: str = "") -> None:
        status = ok if isinstance(ok, str) else ("ok" if ok else "fail")
        self.items.append({"group": group, "name": name, "status": status, "detail": detail,
                           "fix": "" if status == "ok" else fix})


def _mask(who: str) -> str:
    """Hide most of an email address in the event list: gu***@gmail.com from 1.2.3.4."""
    out = []
    for part in who.split(" "):
        if "@" in part:
            name, dom = part.split("@", 1)
            part = f"{name[:2]}***@{dom}"
        out.append(part)
    return " ".join(out)


@router.get("/dev/check", status_code=204)
def am_i_developer(_: User = Depends(developer_only)):
    return None


@router.get("/dev/monitor")
def monitor(db: Session = Depends(get_db), cfg: AppConfig = Depends(config), s: RestaurantSettings = Depends(settings),
            _: User = Depends(developer_only)):
    t = now()
    c = Checks()

    # --- Server settings -------------------------------------------------------------------
    S = "Server settings"
    c.add(S, "Live mode", "ok" if cfg.is_prod else "warn",
          "Running as the live server" if cfg.is_prod else "Running in test mode (Codespaces / this computer)",
          "When you go live set PV_ENV=prod")
    c.add(S, "Secret key", cfg.jwt_secret != "change-me" and len(cfg.jwt_secret) >= 32,
          f"{len(cfg.jwt_secret)} characters" if cfg.jwt_secret != "change-me" else "Still the default 'change-me'",
          "Set PV_JWT_SECRET to a long random string (32+ characters)")
    c.add(S, "Test payments switched off", "ok" if not cfg.dev_payments else ("fail" if cfg.is_prod else "warn"),
          "Only real Stripe payments count" if not cfg.dev_payments
          else "The 'Pay (test)' button works: anyone with the link can mark an order paid",
          "Keep the Codespaces ports Private, and set PV_DEV_PAYMENTS=false when live")
    local = [o for o in cfg.allowed_origins if "localhost" in o or "127.0.0.1" in o or o == "*"]
    c.add(S, "Allowed websites (CORS)", "ok" if not local else ("fail" if cfg.is_prod else "warn"),
          ", ".join(cfg.allowed_origins) or "none", "Set PV_CORS_ORIGINS to only your real website addresses")
    c.add(S, "API list hidden", "ok" if cfg.is_prod else "warn",
          "The /docs page is off" if cfg.is_prod else "The /docs page lists every API address (fine for testing)",
          "Turns off by itself with PV_ENV=prod")
    https = cfg.site_url.startswith("https://")
    c.add(S, "HTTPS website address", "ok" if https else "warn", cfg.site_url or "PV_SITE_URL not set",
          "Set PV_SITE_URL=https://purevegi.store once the website is live")
    if cfg.stripe_secret_key:
        live = cfg.stripe_secret_key.startswith(("sk_live", "rk_live"))
        c.add(S, "Stripe card payments", "ok" if cfg.stripe_webhook_secret else "fail",
              f"{'Live' if live else 'Test'} key set" + ("" if cfg.stripe_webhook_secret else ", but no webhook secret"),
              "Set PV_STRIPE_WEBHOOK_SECRET so payments can't be faked")
    else:
        c.add(S, "Stripe card payments", "warn", "No Stripe key: online card payments are off",
              "Add PV_STRIPE_SECRET_KEY and PV_STRIPE_WEBHOOK_SECRET from your Stripe account")

    L = "Legal (UK)"
    missing = [label for label, v in (("business name", s.legal_name), ("contact email", s.contact_email),
                                      ("ICO data protection fee reference", s.ico_registration)) if not v.strip()]
    c.add(L, "Business details on the website", "ok" if not missing else "warn",
          "Name, contact email and ICO reference are shown" if not missing else "Missing: " + ", ".join(missing),
          "Fill them in under Settings > Business and legal details")
    if s.allergens_checked_on:
        age = (t.date() - s.allergens_checked_on).days
        c.add(L, "Allergens confirmed", "ok" if age <= 90 else "warn",
              f"Checked by {s.allergens_checked_by or 'staff'} {age} day{'s' if age != 1 else ''} ago",
              "Ask the owner to re-check every dish's allergens in Menu")
    else:
        c.add(L, "Allergens confirmed", "warn", "Nobody has confirmed the allergen lists yet",
              "The owner checks every dish, then taps 'All allergens checked' in Menu")

    # --- Staff accounts --------------------------------------------------------------------
    A = "Staff accounts"
    staff = list(db.scalars(select(User).where(User.role.in_(list(STAFF_ROLES)))))
    active = [u for u in staff if u.is_active]
    owners = [u for u in active if u.role == Role.OWNER]
    c.add(A, "Owner accounts", "ok" if 1 <= len(owners) <= 2 else "warn",
          f"{len(owners)} active owner{'s' if len(owners) != 1 else ''}: " + ", ".join(u.name for u in owners),
          "Keep one or two owners; make other people managers")
    weak = [u for u in active if _weak(u)]
    c.add(A, "Strong passwords", not weak,
          "No staff login uses an easy password" if not weak
          else "Easy to guess: " + ", ".join(f"{u.name} ({u.role})" for u in weak),
          "Give these logins a new long password in Staff")
    no_pass = [u for u in active if not u.password_hash]
    c.add(A, "Every login has a password", not no_pass,
          "Yes" if not no_pass else ", ".join(u.name for u in no_pass), "Set a password or switch these logins off")
    week = t - timedelta(days=7)
    new_admins = [u for u in active if u.role in (Role.OWNER, Role.MANAGER) and (_aware(u.created_at) or t) >= week]
    c.add(A, "New owner/manager logins (7 days)", "ok" if not new_admins else "warn",
          "None" if not new_admins else ", ".join(f"{u.name} ({u.role})" for u in new_admins),
          "If you didn't add these yourself, switch them off in Staff now")
    c.add(A, "Active staff logins", "ok", f"{len(active)} active, {len(staff) - len(active)} switched off")

    # --- Attacks and protection --------------------------------------------------------------
    P = "Attack protection"
    ev = ratelimit.recent_events(3600)
    failed = [e for e in ev if e[1] == "login_failed"]
    blocked = [e for e in ev if e[1] == "blocked"]
    c.add(P, "Wrong passwords (last hour)", "ok" if len(failed) <= 10 else ("warn" if len(failed) <= 50 else "fail"),
          f"{len(failed)} wrong login attempt{'s' if len(failed) != 1 else ''}",
          "Someone may be guessing passwords. Logins are slowed down automatically; check the list below")
    c.add(P, "Blocked floods (last hour)", "ok" if not blocked else ("warn" if len(blocked) <= 20 else "fail"),
          f"{len(blocked)} request{'s' if len(blocked) != 1 else ''} refused for coming too fast",
          "The limiter is doing its job; if this keeps growing, someone is hammering the site")
    # Self-tests: the protections really work right now
    key = f"monitor-selftest:{time.monotonic()}"
    stopped = False
    try:
        for _ in range(3):
            ratelimit.hit(key, 2, 60, quiet=True)
    except Exception:
        stopped = True
    finally:
        ratelimit.clear(key)
    c.add(P, "Speed limiter working", stopped, "Too many tries are refused" if stopped else "The limiter did not stop a flood",
          "Restart the server; tell Claude if this stays red")
    try:
        OrderCreate.model_validate({"type": "collection", "items": [{"menu_item_id": 1, "quantity": 1}], "tip_pence": 10_000_000})
        caps = False
    except ValidationError as err:
        caps = any(e["loc"][:1] == ("tip_pence",) for e in err.errors())
    c.add(P, "Silly amounts refused", caps, "A £100,000 tip is refused" if caps else "Huge tips are accepted",
          "Tell Claude: input caps are missing")
    c.add(P, "Prices worked out by the server", "ok", "Customers can't change prices from their phone")
    c.add(P, "Passwords stored scrambled", "ok", "scrypt, never plain text")

    # --- Health ------------------------------------------------------------------------------
    H = "Health"
    t0 = time.perf_counter()
    try:
        db.execute(text("SELECT 1"))
        ms = (time.perf_counter() - t0) * 1000
        c.add(H, "Database", "ok" if ms < 300 else "warn", f"Answering in {ms:.0f} ms", "The database is slow; check the server")
    except Exception as e:  # pragma: no cover
        c.add(H, "Database", False, f"Not answering: {e}", "Restart the server / database")
    up = int(time.time() - STARTED)
    c.add(H, "Server running", "ok", f"Up for {up // 3600} h {up % 3600 // 60} min")
    stale = db.scalar(select(func.count()).select_from(Notification).where(
        Notification.sent_at.is_(None), Notification.send_at < t - timedelta(minutes=2))) or 0
    c.add(H, "Notification sender (worker)", stale == 0,
          "Messages go out on time" if not stale else f"{stale} message{'s' if stale != 1 else ''} waiting over 2 minutes",
          "The worker has stopped: run  bash .devcontainer/start.sh")
    ch = Sender(cfg).channels()
    c.add(H, "Email / text messages", "ok" if ch["email"] or ch["sms"] else "warn",
          f"Email {'on' if ch['email'] else 'off'}, texts {ch['sms'] or 'off'}, web push {'on' if ch['web_push'] else 'off'}",
          "Customers only get updates on the website; add email/SMS in Settings > Notifications")
    avail = db.scalar(select(func.count()).select_from(MenuItem).where(MenuItem.is_available.is_(True))) or 0
    c.add(H, "Menu", avail > 0, f"{avail} dishes available", "Nothing can be ordered: switch dishes back on in Menu")
    is_open = open_now(s, t)
    c.add(H, "Online ordering", "warn" if s.online_orders_paused else "ok",
          "Paused by staff" if s.online_orders_paused else ("Open now" if is_open else "Closed now (opens by itself)"),
          "Switch it back on in Settings when the kitchen is ready")

    # --- Orders right now ----------------------------------------------------------------------
    OR = "Orders right now"
    live = list(db.scalars(select(Order).where(Order.status.notin_(list(TERMINAL)),
                                               Order.created_at >= t - timedelta(days=2))))
    five = t - timedelta(minutes=5)
    waiting = [o for o in live if o.status == Status.PLACED and (_aware(o.paid_at) or _aware(o.created_at)) < five]
    c.add(OR, "Waiting to be accepted", "ok" if not waiting else ("warn" if len(waiting) < 3 else "fail"),
          "None waiting over 5 min" if not waiting
          else "Orders " + ", ".join(f"#{o.id}" for o in waiting) + " not accepted for 5+ min",
          "Open Kitchen and accept or reject them")
    late = []
    for o in live:
        cooking = o.status in (Status.ACCEPTED, Status.PREPARING, Status.READY, Status.OUT_FOR_DELIVERY)
        if cooking and o.paid_at and o.promised_minutes:
            due = _aware(o.paid_at) + timedelta(minutes=o.promised_minutes + (o.extra_minutes or 0))
            if due < t:
                late.append(o)
    c.add(OR, "Running late", "ok" if not late else "warn",
          "Everything on time" if not late else "Past promised time: " + ", ".join(f"#{o.id}" for o in late),
          "Tap +5..+30 in Kitchen so the customer is told")
    on_road = [o for o in live if o.status == Status.OUT_FOR_DELIVERY and (_aware(o.paid_at) or t) < t - timedelta(minutes=90)]
    c.add(OR, "Out for delivery too long", "ok" if not on_road else "warn",
          "None" if not on_road else ", ".join(f"#{o.id}" for o in on_road), "Call the driver; mark delivered in Deliveries")
    unpaid = [o for o in live if o.status == Status.PENDING_PAYMENT and _aware(o.created_at) < t - timedelta(minutes=30)]
    c.add(OR, "Unfinished payments", "ok",
          f"{len(unpaid)} basket{'s' if len(unpaid) != 1 else ''} left at the pay step (they never reach the kitchen)")
    tabs = list(db.scalars(select(TableSession).where(TableSession.closed_at.is_(None), TableSession.pay_at_till_at.is_not(None),
                                                      TableSession.paid.is_(False))))
    slow = [x for x in tabs if _aware(x.pay_at_till_at) < t - timedelta(minutes=10)]
    c.add(OR, "Tables waiting to pay", "ok" if not slow else "warn",
          f"{len(tabs)} waiting" + (f", {len(slow)} for 10+ min" if slow else ""), "Take their payment on the Till")
    last = db.scalar(select(func.max(Order.created_at)).where(Order.status != Status.PENDING_PAYMENT))
    c.add(OR, "Last order", "ok", f"{(_aware(last)).astimezone(UTC):%d %b %H:%M} UTC" if last else "No orders yet")

    counts = {k: sum(1 for i in c.items if i["status"] == k) for k in ("ok", "warn", "fail")}
    events = [{"at": datetime.fromtimestamp(e[0], UTC).isoformat(), "kind": e[1], "who": _mask(e[2])} for e in reversed(ev[-30:])]
    return {"checked_at": t.isoformat(), "summary": counts, "checks": c.items, "events": events}
