"""One-off changes to an existing database, applied once each when the API starts.

Each upgrade has a name; once applied it is recorded in the restaurant settings
(applied_upgrades), so it never runs twice and staff changes made afterwards are kept.
"""

from __future__ import annotations

from datetime import time

from pydantic import HttpUrl
from sqlalchemy import select

from . import models
from .domain.settings import WEEKDAYS, DayHours
from .menu_data import SAUCE_GROUP, SAUCES, wants_sauce
from .services.settings_store import get_settings, save_settings


def _sauces(db) -> None:
    """Nov 2026: free "choose up to 2 sauces" on burgers, wraps, street food and fries."""
    items = db.scalars(select(models.MenuItem).join(models.Category).where(models.Category.is_active.is_(True))).all()
    for item in items:
        if not wants_sauce(item.category.name, item.name) or any(g.name == SAUCE_GROUP for g in item.option_groups):
            continue
        meal = next((g for g in item.option_groups if g.name == "Make it a meal"), None)
        sort = meal.sort_order if meal else max((g.sort_order for g in item.option_groups), default=-1) + 1
        for g in item.option_groups:
            if g.sort_order >= sort:
                g.sort_order += 1
        item.option_groups.append(models.OptionGroup(
            name=SAUCE_GROUP, min_choices=0, max_choices=2, sort_order=sort,
            options=[models.Option(name=n, price_pence=0) for n in SAUCES]))


def _nov_2026_service(db, s) -> None:
    """Nov 2026: delivery as soon as possible (about 45 min); no table booking."""
    s.delivery_minutes = 45
    s.bookings_enabled = False


def _delivery_every_day(db, s) -> None:
    """Nov 2026: delivery every day, Monday-Thursday 6pm-10pm, Friday-Sunday 5pm-10pm."""
    s.delivery_hours = {d: DayHours(opens=time(17 if d in ("friday", "saturday", "sunday") else 18), closes=time(22))
                        for d in WEEKDAYS}


def _google_review_link(db, s) -> None:
    """Nov 2026: Pure Vegi's Google review link, so customers are asked for a review after ordering."""
    if not s.google_review_url:
        s.google_review_url = HttpUrl("https://share.google/hsH0vOyjGgbTKB4ec")


REVIEW_FORM = ("https://www.google.com/search?q=Pure+Vegi&kgmid=/g/11b6xb_9h5"
               "#lrd=0x4870bd25ee4fac5d:0xa76dda2336799802,3,,,,")


def _google_review_form(db, s) -> None:
    """Nov 2026: open Google's "write a review" box directly (the ,3 at the end) instead of the Maps page."""
    if not s.google_review_url or "share.google" in str(s.google_review_url):
        s.google_review_url = HttpUrl(REVIEW_FORM)


def _identity(db, s) -> None:
    """Dec 2026: one account per inbox and per phone number. Fill in the email key and store phone
    numbers one way (+44...). A number that would clash with another account is left as it was."""
    from .domain.identity import email_key, uk_phone

    users = db.scalars(select(models.User)).all()
    taken = {u.phone for u in users if u.phone}
    for u in users:
        if u.email and not u.email_key:
            u.email_key = email_key(u.email)
        if u.phone:
            try:
                tidy = uk_phone(u.phone)
            except ValueError:
                continue
            if tidy != u.phone and tidy not in taken:
                taken.discard(u.phone)
                taken.add(tidy)
                u.phone = tidy
    db.flush()


def _menu_dec_2026(db, s) -> None:
    """Dec 2026: shakes and lassi are listed under Desserts; Tandoori Paneer pizza has no vegan option (paneer)."""
    from .menu_data import NOT_VEGAN_PIZZAS

    cats = {c.name: c for c in db.scalars(select(models.Category)).all()}
    shakes, desserts = cats.get("Shakes & Lassi"), cats.get("Desserts")
    if shakes and desserts and shakes.id != desserts.id:
        last = max((i.sort_order or 0 for i in desserts.items), default=0)
        for n, item in enumerate(sorted(shakes.items, key=lambda i: (i.sort_order or 0, i.id)), start=1):
            item.category_id, item.sort_order = desserts.id, last + n
        shakes.is_active = False
    for item in db.scalars(select(models.MenuItem).where(models.MenuItem.name.in_(NOT_VEGAN_PIZZAS))).all():
        if item.category and "pizza" in item.category.name.lower():
            for g in [g for g in item.option_groups if g.name == "Vegan option"]:
                item.option_groups.remove(g)
                db.delete(g)
    db.flush()


UPGRADES = [("sauces-2026-11", lambda db, s: _sauces(db)), ("service-2026-11", _nov_2026_service),
            ("delivery-hours-2026-11", _delivery_every_day), ("google-review-2026-11", _google_review_link),
            ("google-review-form-2026-11", _google_review_form), ("identity-2026-12", _identity),
            ("menu-2026-12", _menu_dec_2026)]


def apply(db) -> list[str]:
    s = get_settings(db)
    done = []
    for name, fn in UPGRADES:
        if name in s.applied_upgrades:
            continue
        fn(db, s)
        s.applied_upgrades = [*s.applied_upgrades, name]
        done.append(name)
    if done:
        save_settings(db, s)
        db.commit()
    return done
