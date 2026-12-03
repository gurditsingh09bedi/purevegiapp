"""Move the set-up from the test site to the live site: menu (with photos and choices), tables and settings.

Owner only. Export on the test site (Codespaces), import once on the new live site before the first order.
Orders, customers and staff logins are never copied: the live site starts clean.
"""

from __future__ import annotations

import base64
from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import require, settings
from ..domain.settings import RestaurantSettings
from ..models import Category, DiningTable, MenuItem, Option, OptionGroup, Order, Photo, TableSession, User
from ..services.settings_store import save_settings

router = APIRouter(prefix="/admin/transfer", tags=["transfer"])
owner_only = require()

ITEM_FIELDS = ("name", "description", "price_pence", "image_url", "model_3d_url", "is_vegan", "spice_level", "allergens",
               "is_available", "sort_order")
# Settings that belong to one site and must never be copied across.
SKIP_SETTINGS = {"applied_upgrades", "special_item_id", "special_day", "special_note", "online_orders_paused"}


@router.get("/export")
def export_setup(db: Session = Depends(get_db), s: RestaurantSettings = Depends(settings), _: User = Depends(owner_only)):
    cats = db.scalars(select(Category).order_by(Category.sort_order, Category.id)).all()
    used_photos: set[int] = set()
    out_cats = []
    for c in cats:
        items = []
        for it in c.items:
            row = {f: getattr(it, f) for f in ITEM_FIELDS}
            if (it.image_url or "").startswith("/photos/"):
                used_photos.add(int(it.image_url.rsplit("/", 1)[1]))
            row["option_groups"] = [
                {"name": g.name, "min_choices": g.min_choices, "max_choices": g.max_choices, "shown_if": g.shown_if,
                 "sort_order": g.sort_order,
                 "options": [{"name": o.name, "price_pence": o.price_pence, "is_available": o.is_available} for o in g.options]}
                for g in it.option_groups
            ]
            items.append(row)
        out_cats.append({"name": c.name, "sort_order": c.sort_order, "is_active": c.is_active, "items": items})
    photos = {}
    for pid in sorted(used_photos):
        p = db.get(Photo, pid)
        if p:
            photos[str(pid)] = {"content_type": p.content_type, "data": base64.b64encode(p.data).decode()}
    tables = [{"number": t.number, "seats": t.seats}
              for t in db.scalars(select(DiningTable).where(DiningTable.is_active.is_(True)).order_by(DiningTable.id))]
    sets = {k: v for k, v in s.model_dump(mode="json").items() if k not in SKIP_SETTINGS}
    return {"pure_vegi_setup": 1, "settings": sets, "categories": out_cats, "tables": tables, "photos": photos}


@router.post("/import")
def import_setup(data: Annotated[dict, Body()], db: Session = Depends(get_db), s: RestaurantSettings = Depends(settings),
                 _: User = Depends(owner_only)):
    if data.get("pure_vegi_setup") != 1:
        raise HTTPException(422, "that isn't a Pure Vegi set-up file")
    if db.scalar(select(func.count()).select_from(Order)):
        raise HTTPException(409, "this site already has orders: the set-up can only be imported into a new site")
    try:
        new_settings = RestaurantSettings.model_validate(
            {**s.model_dump(mode="json"), **{k: v for k, v in (data.get("settings") or {}).items() if k not in SKIP_SETTINGS}})
    except ValidationError as e:
        raise HTTPException(422, f"the settings in the file aren't valid: {e.errors(include_url=False)[:1]}") from None

    # Photos first, so the dishes can point at their new numbers.
    photo_map = {}
    for old_id, p in (data.get("photos") or {}).items():
        raw = base64.b64decode(p["data"])
        if p.get("content_type") not in ("image/jpeg", "image/png", "image/webp") or len(raw) > 3 * 1024 * 1024:
            continue
        photo = Photo(content_type=p["content_type"], data=raw)
        db.add(photo)
        db.flush()
        photo_map[f"/photos/{old_id}"] = f"/photos/{photo.id}"

    # Replace the whole menu (a new site only has the starter menu).
    for model in (Option, OptionGroup, MenuItem, Category):
        db.query(model).delete()
    n_items = 0
    for c in data.get("categories") or []:
        cat = Category(name=c["name"][:80], sort_order=c.get("sort_order", 0), is_active=c.get("is_active", True))
        db.add(cat)
        db.flush()
        for it in c.get("items") or []:
            fields = {f: it.get(f) for f in ITEM_FIELDS if f in it}
            if fields.get("image_url") in photo_map:
                fields["image_url"] = photo_map[fields["image_url"]]
            item = MenuItem(category_id=cat.id, **fields)
            for g in it.get("option_groups") or []:
                item.option_groups.append(OptionGroup(
                    name=g["name"], min_choices=g.get("min_choices", 0), max_choices=g.get("max_choices", 1),
                    shown_if=g.get("shown_if"), sort_order=g.get("sort_order"),
                    options=[Option(name=o["name"], price_pence=o.get("price_pence", 0), is_available=o.get("is_available", True))
                             for o in g.get("options") or []]))
            db.add(item)
            n_items += 1

    # Tables: same numbers as the test site (QR codes are made fresh on the live site).
    n_tables = 0
    if data.get("tables") and not db.scalar(select(func.count()).select_from(TableSession)):
        db.query(DiningTable).delete()
        for t in data["tables"]:
            db.add(DiningTable(number=str(t["number"])[:16], seats=int(t.get("seats", 4))))
            n_tables += 1

    save_settings(db, new_settings)
    db.commit()
    return {"categories": len(data.get("categories") or []), "dishes": n_items, "photos": len(photo_map), "tables": n_tables}
