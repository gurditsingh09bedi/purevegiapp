"""Owner / manager panel: settings, menu, offers, staff, tables, orders."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import AppConfig
from ..db import get_db
from ..deps import admin_only, config, now, settings
from ..domain.identity import email_key, password_problem
from ..domain.order_flow import Status
from ..domain.settings import RestaurantSettings
from ..models import Category, DiningTable, MenuItem, Option, OptionGroup, Order, Photo, Promotion, Role, TableSession, User
from ..schemas import (
    CategoryIn,
    CategoryOut,
    CustomerOut,
    DayReportIn,
    MenuItemIn,
    MenuItemOut,
    NotifyTestIn,
    OrderOut,
    PromotionIO,
    ReportIn,
    StaffIn,
    StaffPasswordIn,
    TableIn,
    TableOut,
    UserOut,
)
from ..security import hash_password, table_token
from ..services.notify import Sender
from ..services.settings_store import save_settings
from .orders import order_out

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(admin_only)])


# --- Allergens: the owner confirms the list is right ---------------------------------------


@router.post("/allergens/confirm", response_model=RestaurantSettings)
def confirm_allergens(db: Session = Depends(get_db), s: RestaurantSettings = Depends(settings), actor: User = Depends(admin_only),
                      at: datetime = Depends(now)):
    """Records who checked every dish's allergens, and when (shown on the website's allergen page)."""
    from zoneinfo import ZoneInfo

    s.allergens_checked_on = at.astimezone(ZoneInfo(s.timezone)).date()
    s.allergens_checked_by = actor.name
    save_settings(db, s)
    db.commit()
    return s


# --- Dish photos ---------------------------------------------------------------------------

MAX_PHOTO = 3 * 1024 * 1024
# Only real pictures: the file's first bytes must say JPEG, PNG or WebP (a renamed script is refused).
_SIGNATURES = {b"\xff\xd8\xff": "image/jpeg", b"\x89PNG\r\n\x1a\n": "image/png"}


def _photo_type(data: bytes) -> str | None:
    for sig, kind in _SIGNATURES.items():
        if data.startswith(sig):
            return kind
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


@router.post("/photos", status_code=201)
def upload_photo(file: Annotated[UploadFile, File()], db: Session = Depends(get_db)):
    """Upload a dish photo (JPEG, PNG or WebP, up to 3 MB). Returns the address to save as the dish's photo."""
    data = file.file.read(MAX_PHOTO + 1)
    if len(data) > MAX_PHOTO:
        raise HTTPException(413, "that photo is too big (3 MB at most)")
    kind = _photo_type(data)
    if kind is None:
        raise HTTPException(415, "please choose a JPEG, PNG or WebP photo")
    photo = Photo(content_type=kind, data=data)
    db.add(photo)
    db.commit()
    return {"url": f"/photos/{photo.id}"}


# --- Settings: every number the owner can change ----------------------------------------


@router.get("/settings", response_model=RestaurantSettings)
def get_all_settings(s: RestaurantSettings = Depends(settings)):
    return s


@router.patch("/settings", response_model=RestaurantSettings)
def update_settings(changes: dict, db: Session = Depends(get_db), s: RestaurantSettings = Depends(settings)):
    """Send only the fields to change, e.g. {"slot_minutes": 20, "fee_beyond_free_pence": 250}."""
    unknown = set(changes) - set(RestaurantSettings.model_fields)
    if unknown:
        raise HTTPException(422, f"unknown settings: {', '.join(sorted(unknown))}")
    try:
        new = RestaurantSettings.model_validate({**s.model_dump(mode="json"), **changes})
    except ValidationError as e:
        raise HTTPException(422, e.errors(include_url=False, include_context=False)) from None
    save_settings(db, new)
    db.commit()
    return new


# --- Notifications: which channels are switched on, and a test message ------------------


def get_sender(cfg: AppConfig = Depends(config)) -> Sender:
    return Sender(cfg)


@router.get("/notify-status")
def notify_status(sender: Sender = Depends(get_sender)):
    return sender.channels()


@router.post("/notify-test")
def notify_test(body: NotifyTestIn, sender: Sender = Depends(get_sender)):
    """Send a test email and/or text so the owner can check the setup."""
    out = {}
    if body.email:
        out["email"] = sender.email(body.email, "Test message", "If you can read this, Pure Vegi emails are working.")
    if body.phone:
        out["sms"] = sender.sms(body.phone, "Pure Vegi test: if you can read this, texts are working.")
    return out


# --- Menu --------------------------------------------------------------------------------


@router.get("/menu", response_model=list[CategoryOut])
def full_menu(db: Session = Depends(get_db)):
    """Every category and dish, including hidden categories and sold-out dishes."""
    return db.scalars(select(Category).order_by(Category.sort_order, Category.id)).all()


@router.post("/categories", response_model=CategoryOut, status_code=201)
def create_category(body: CategoryIn, db: Session = Depends(get_db)):
    c = Category(**body.model_dump())
    db.add(c)
    db.commit()
    return c


@router.put("/categories/{cid}", response_model=CategoryOut)
def update_category(cid: int, body: CategoryIn, db: Session = Depends(get_db)):
    c = db.get(Category, cid) or _404("category")
    for k, v in body.model_dump().items():
        setattr(c, k, v)
    db.commit()
    return c


def _apply_item(item: MenuItem, body: MenuItemIn) -> None:
    data = body.model_dump(exclude={"option_groups"})
    for k, v in data.items():
        setattr(item, k, v)
    item.option_groups = [
        OptionGroup(
            name=g.name,
            min_choices=g.min_choices,
            max_choices=g.max_choices,
            shown_if=g.shown_if or None,
            sort_order=i,
            options=[Option(name=o.name, price_pence=o.price_pence, is_available=o.is_available) for o in g.options],
        )
        for i, g in enumerate(body.option_groups)
    ]


@router.post("/items", response_model=MenuItemOut, status_code=201)
def create_item(body: MenuItemIn, db: Session = Depends(get_db)):
    db.get(Category, body.category_id) or _404("category")
    item = MenuItem()
    _apply_item(item, body)
    db.add(item)
    db.commit()
    return item


@router.put("/items/{item_id}", response_model=MenuItemOut)
def update_item(item_id: int, body: MenuItemIn, db: Session = Depends(get_db)):
    item = db.get(MenuItem, item_id) or _404("dish")
    _apply_item(item, body)
    db.commit()
    return item


@router.post("/items/{item_id}/availability", response_model=MenuItemOut)
def set_availability(item_id: int, available: bool, db: Session = Depends(get_db)):
    """Sold out ("86") hides the dish from ordering on every channel at once."""
    item = db.get(MenuItem, item_id) or _404("dish")
    item.is_available = available
    db.commit()
    return item


# --- Offers ------------------------------------------------------------------------------


@router.get("/promotions", response_model=list[PromotionIO])
def list_promotions(db: Session = Depends(get_db)):
    return db.scalars(select(Promotion).order_by(Promotion.id.desc())).all()


@router.post("/promotions", response_model=PromotionIO, status_code=201)
def create_promotion(body: PromotionIO, db: Session = Depends(get_db)):
    data = body.model_dump(exclude={"id", "uses"})
    data["code"] = data["code"].strip().upper() if data["code"] else None
    if data["code"] and db.scalar(select(Promotion).where(Promotion.code == data["code"])):
        raise HTTPException(409, "that code already exists")
    p = Promotion(**data)
    db.add(p)
    db.commit()
    return p


@router.put("/promotions/{pid}", response_model=PromotionIO)
def update_promotion(pid: int, body: PromotionIO, db: Session = Depends(get_db)):
    p = db.get(Promotion, pid) or _404("offer")
    for k, v in body.model_dump(exclude={"id", "uses"}).items():
        setattr(p, k, v.strip().upper() if k == "code" and v else v)
    db.commit()
    return p


# --- Staff -------------------------------------------------------------------------------


@router.get("/staff", response_model=list[UserOut])
def list_staff(db: Session = Depends(get_db)):
    return db.scalars(select(User).where(User.role != Role.CUSTOMER).order_by(User.id)).all()


def _may_manage(actor: User, u: User) -> None:
    """Managers look after kitchen, front-of-house and driver logins; only the owner looks after managers;
    nobody can lock out or reset an owner from here."""
    if u.role == Role.OWNER:
        raise HTTPException(409, "the owner's login can't be changed here (the owner changes their own password)")
    if u.role == Role.MANAGER and actor.role != Role.OWNER:
        raise HTTPException(403, "only the owner can change a manager's login")


@router.post("/staff/{user_id}/active", response_model=UserOut)
def set_staff_active(user_id: int, active: bool, db: Session = Depends(get_db), actor: User = Depends(admin_only)):
    """Switch a staff login off when someone leaves (their history stays). They are logged out at once."""
    u = db.get(User, user_id) or _404("staff member")
    if u.role == Role.CUSTOMER:
        raise HTTPException(404, "staff member not found")
    _may_manage(actor, u)
    u.is_active = active
    db.commit()
    return u


@router.post("/staff/{user_id}/password", status_code=204)
def reset_staff_password(user_id: int, body: StaffPasswordIn, db: Session = Depends(get_db), actor: User = Depends(admin_only)):
    """Give a member of staff a new password (forgotten, or someone else knew it). Logs them out everywhere."""
    u = db.get(User, user_id) or _404("staff member")
    if u.role == Role.CUSTOMER:
        raise HTTPException(404, "staff member not found")
    _may_manage(actor, u)
    if problem := password_problem(body.password, u.email or "", u.name):
        raise HTTPException(422, problem)
    u.password_hash = hash_password(body.password)
    db.commit()


@router.post("/staff", response_model=UserOut, status_code=201)
def create_staff(body: StaffIn, db: Session = Depends(get_db), actor: User = Depends(admin_only)):
    from .auth import find_duplicate

    if body.role in {Role.OWNER, Role.CUSTOMER}:
        raise HTTPException(422, "staff can be kitchen, waiter, driver or manager")
    if body.role == Role.MANAGER and actor.role != Role.OWNER:
        raise HTTPException(403, "only the owner can add managers")
    if dup := find_duplicate(db, body.email, body.phone):
        raise HTTPException(409, dup.split(" - ")[0])
    if problem := password_problem(body.password, body.email, body.name):
        raise HTTPException(422, problem)
    u = User(name=body.name.strip(), email=body.email.lower(), email_key=email_key(body.email), phone=body.phone,
             password_hash=hash_password(body.password), role=body.role)
    db.add(u)
    db.commit()
    return u


# --- Customers: find an account, block someone abusing the site ----------------------------


@router.get("/customers", response_model=list[CustomerOut])
def find_customers(q: str = "", db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    """Search by name, email or phone (any spelling of the number). Newest first, at most 50."""
    from ..domain.identity import uk_phone_or_raw

    query = select(User).where(User.role == Role.CUSTOMER)
    text = q.strip()
    if text:
        like = f"%{text.lower()}%"
        phone = uk_phone_or_raw(text)
        cond = func.lower(User.name).like(like) | func.lower(User.email).like(like) | (User.phone == phone)
        digits = "".join(ch for ch in text if ch.isdigit())
        if len(digits) >= 5:
            cond = cond | User.phone.like(f"%{digits[-9:]}%")
        query = query.where(cond)
    if cfg.developers:
        query = query.where(func.lower(User.email).notin_(sorted(cfg.developers)))
    users = db.scalars(query.order_by(User.id.desc()).limit(50)).all()
    counts = dict(db.execute(select(Order.user_id, func.count()).where(Order.user_id.in_([u.id for u in users]))
                             .group_by(Order.user_id)).all()) if users else {}
    return [CustomerOut.model_validate(u).model_copy(update={"orders": counts.get(u.id, 0)}) for u in users]


@router.post("/customers/{user_id}/active", response_model=CustomerOut)
def set_customer_active(user_id: int, active: bool, db: Session = Depends(get_db)):
    """Block (or unblock) a customer: they are logged out, can't log in, and their phone number can't place orders."""
    u = db.get(User, user_id)
    if u is None or u.role != Role.CUSTOMER:
        raise HTTPException(404, "customer not found")
    u.is_active = active
    db.commit()
    return CustomerOut.model_validate(u)


# --- Tables ------------------------------------------------------------------------------


@router.get("/tables", response_model=list[TableOut])
def list_tables(db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    out = []
    for t in db.scalars(select(DiningTable).where(DiningTable.is_active.is_(True)).order_by(DiningTable.id)).all():
        row = TableOut.model_validate(t)
        row.qr_url = f"/t/{table_token(t.id, cfg.jwt_secret)}"  # prefix with the website domain when printing
        out.append(row)
    return out


def _number_free(db: Session, number: str, skip_id: int | None = None) -> None:
    other = db.scalar(select(DiningTable).where(DiningTable.number == number.strip()))
    if other is not None and other.id != skip_id:
        raise HTTPException(409, f"there is already a table {number}")


@router.post("/tables", response_model=TableOut, status_code=201)
def create_table(body: TableIn, db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    if not body.number.strip():
        raise HTTPException(422, "give the table a number or name")
    _number_free(db, body.number)
    t = DiningTable(number=body.number.strip(), seats=body.seats)
    db.add(t)
    db.commit()
    row = TableOut.model_validate(t)
    row.qr_url = f"/t/{table_token(t.id, cfg.jwt_secret)}"
    return row


@router.put("/tables/{table_id}", response_model=TableOut)
def update_table(table_id: int, body: TableIn, db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    """Rename a table or change its seats. Its QR code stays the same."""
    t = db.get(DiningTable, table_id)
    if t is None or not t.is_active:
        _404("table")
    _number_free(db, body.number, skip_id=t.id)
    t.number, t.seats = body.number.strip(), body.seats
    db.commit()
    row = TableOut.model_validate(t)
    row.qr_url = f"/t/{table_token(t.id, cfg.jwt_secret)}"
    return row


@router.delete("/tables/{table_id}", status_code=204)
def delete_table(table_id: int, db: Session = Depends(get_db)):
    """Remove a table. Its QR code stops working. Past orders keep their history, so a table that was
    ever used is hidden rather than erased (and its number is freed for a new table)."""
    t = db.get(DiningTable, table_id)
    if t is None or not t.is_active:
        _404("table")
    if db.scalar(select(TableSession).where(TableSession.table_id == t.id, TableSession.closed_at.is_(None))):
        raise HTTPException(409, f"table {t.number} has an open bill: take payment first")
    used = db.scalar(select(func.count(TableSession.id)).where(TableSession.table_id == t.id))
    if used:
        t.is_active = False
        t.number = f"old{t.id}-{t.number}"[:16]
    else:
        db.delete(t)
    db.commit()


# --- Orders and reports -----------------------------------------------------------------


@router.get("/orders", response_model=list[OrderOut])
def list_orders(status: Status | None = None, limit: int = 100, db: Session = Depends(get_db),
                s: RestaurantSettings = Depends(settings)):
    q = select(Order).order_by(Order.id.desc()).limit(min(limit, 500))
    if status:
        q = q.where(Order.status == status)
    return [order_out(o, s) for o in db.scalars(q).all()]


@router.get("/reports/sales")
def sales_report(start: datetime, end: datetime, db: Session = Depends(get_db)):
    """Paid sales between two times, by order type (pence)."""
    rows = db.execute(
        select(Order.type, func.count(Order.id), func.sum(Order.total_pence), func.sum(Order.tip_pence))
        .where(Order.paid_at >= start, Order.paid_at < end, Order.status.not_in([Status.REJECTED, Status.CANCELLED]))
        .group_by(Order.type)
    ).all()
    return [{"type": t.value, "orders": n, "total_pence": total or 0, "tips_pence": tips or 0} for t, n, total, tips in rows]


@router.post("/reports/payments")
def payments_report(body: ReportIn, request: Request, db: Session = Depends(get_db), actor: User = Depends(admin_only)):
    """Paid sales between two times by how they were paid: card / cash at the till, or online (pence).
    The takings are private: the owner or manager types their own password again every time."""

    _takings_password(actor, body.password, request)
    start, end = body.start, body.end
    rows = db.execute(
        select(Order.payment_method, func.count(Order.id), func.sum(Order.total_pence))
        .where(Order.paid_at >= start, Order.paid_at < end, Order.status.not_in([Status.REJECTED, Status.CANCELLED]))
        .group_by(Order.payment_method)
    ).all()
    return [{"method": m or "online", "orders": n, "total_pence": total or 0} for m, n, total in rows]


def _takings_password(actor: User, password: str, request: Request) -> None:
    from ..ratelimit import client_ip, hit, note
    from ..security import verify_password

    hit(f"takings:{actor.id}", 10, 900)
    if not actor.password_hash or not verify_password(password, actor.password_hash):
        note("login_failed", f"{actor.email} (takings password) from {client_ip(request)}")
        raise HTTPException(403, "that password isn't right")  # 403, not 401: a typo must not log you out


_CHANNEL = {"delivery": "Online delivery", "collection": "Online collection", "dine_in": "Table (QR)",
            "takeaway": "Till takeaway", "eat_in": "Till eat in", "phone_delivery": "Phone delivery",
            "phone_collection": "Phone collection"}


@router.post("/reports/day")
def end_of_day(body: DayReportIn, request: Request, db: Session = Depends(get_db), actor: User = Depends(admin_only),
               s: RestaurantSettings = Depends(settings)):
    """End-of-day report for one day (restaurant time): takings by card / cash / online with tips, by channel,
    refunds, best sellers. Password needed every time, like the takings."""
    from collections import Counter
    from datetime import time as dtime
    from datetime import timedelta
    from zoneinfo import ZoneInfo

    _takings_password(actor, body.password, request)
    tz = ZoneInfo(s.timezone)
    start = datetime.combine(body.day, dtime(0), tz)
    end = start + timedelta(days=1)
    orders = db.scalars(select(Order).where(Order.paid_at >= start, Order.paid_at < end).order_by(Order.paid_at)).all()
    good = [o for o in orders if o.status not in (Status.REJECTED, Status.CANCELLED)]
    refunded = [o for o in orders if o.status in (Status.REJECTED, Status.CANCELLED)]

    methods = {}
    for m in ("card", "cash", "online"):
        mine = [o for o in good if (o.payment_method or "online") == m]
        methods[m] = {"orders": len(mine), "total_pence": sum(o.total_pence for o in mine),
                      "tips_pence": sum(o.tip_pence or 0 for o in mine)}
    channels = Counter()
    channel_pence = Counter()
    for o in good:
        key = o.service if o.channel == "till" and o.service else (o.type.value if hasattr(o.type, "value") else str(o.type))
        key = {"delivery": "phone_delivery", "collection": "phone_collection"}.get(key, key) if o.channel == "till" else key
        channels[_CHANNEL.get(key, key)] += 1
        channel_pence[_CHANNEL.get(key, key)] += o.total_pence
    dishes = Counter()
    for o in good:
        for it in o.items:
            dishes[it.name] += it.quantity
    total = sum(o.total_pence for o in good)
    local = lambda d: (d if d.tzinfo else d.replace(tzinfo=ZoneInfo("UTC"))).astimezone(tz).strftime("%H:%M")  # noqa: E731
    return {
        "day": body.day.isoformat(),
        "made_by": actor.name,
        "orders": len(good),
        "total_pence": total,
        "average_pence": total // len(good) if good else 0,
        "subtotal_pence": sum(o.subtotal_pence for o in good),
        "discount_pence": sum(o.discount_pence or 0 for o in good),
        "delivery_fee_pence": sum(o.delivery_fee_pence or 0 for o in good),
        "tips_pence": sum(o.tip_pence or 0 for o in good),
        "methods": methods,
        "channels": [{"name": k, "orders": v, "total_pence": channel_pence[k]} for k, v in channels.most_common()],
        "refunded": {"orders": len(refunded), "total_pence": sum(o.total_pence for o in refunded)},
        "top_dishes": [{"name": k, "quantity": v} for k, v in dishes.most_common(10)],
        "first_sale": local(good[0].paid_at) if good else None,
        "last_sale": local(good[-1].paid_at) if good else None,
    }


def _404(what: str):
    raise HTTPException(404, f"{what} not found")
