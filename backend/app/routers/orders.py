"""Customer ordering, payment and tracking."""

import logging
from datetime import datetime

import jwt
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import AppConfig
from ..db import get_db
from ..deps import config, current_user, now, optional_user, require, settings
from ..domain.order_flow import OrderType, Status
from ..domain.settings import RestaurantSettings
from ..models import INSIDE_ROLES, Order, Role, User, utcnow
from ..ratelimit import limit
from ..realtime import Outbox, get_outbox
from ..schemas import OrderCreate, OrderOut, PaymentStart, ReceiptIn
from ..security import create_token, decode_token
from ..services import orders as svc
from ..services import payments

log = logging.getLogger(__name__)

router = APIRouter(tags=["orders"])


def with_details():
    """Load an order list's dishes, timeline and table in a few queries instead of three per order."""
    from sqlalchemy.orm import selectinload

    from ..models import TableSession

    return (selectinload(Order.items), selectinload(Order.events),
            selectinload(Order.table_session).selectinload(TableSession.table))


def order_out(order: Order, s: RestaurantSettings) -> OrderOut:
    out = OrderOut.model_validate(order)
    out.ready_at = svc.ready_time(order, s)
    out.arrive_by = svc.arrive_by(order, s)
    out.table_number = order.table_session.table.number if order.table_session else None
    return out


def _can_view(order: Order, user: User | None, guest_phone: str | None = None, order_token: str | None = None,
              secret: str | None = None) -> bool:
    """Staff, the customer's own account, or whoever holds the order's private tracking token.
    (Looking an order up by phone number was removed: anyone who knew a number could read the address.)"""
    if user and (user.role in INSIDE_ROLES or order.user_id == user.id):
        return True
    if user and user.role == Role.DRIVER and order.type == OrderType.DELIVERY:  # drivers: deliveries only
        return True
    # Guests (and table guests) track with the order token returned when the order was placed.
    if order_token and secret:
        try:
            if decode_token(order_token, secret, kind="order")["sub"] == str(order.id):
                return True
        except jwt.PyJWTError:
            pass
    return False


@router.post("/orders", response_model=OrderOut, status_code=201, dependencies=[Depends(limit("orders", 30, 600))])
def place_order(
    body: OrderCreate,
    db: Session = Depends(get_db),
    user: User | None = Depends(optional_user),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    outbox: Outbox = Depends(get_outbox),
    at: datetime = Depends(now),
):
    try:
        order = svc.create_order(db, outbox, body, user, s, cfg, at)
    except svc.OrderError as e:
        db.rollback()
        raise HTTPException(e.status_code, str(e)) from None
    db.commit()
    out = order_out(order, s)
    out.view_token = create_token(str(order.id), cfg.jwt_secret, minutes=60 * 24 * 30, kind="order")
    out.pay_code = order.pay_code
    return out


@router.post("/orders/{order_id}/pay", response_model=PaymentStart)
def start_payment(
    order_id: int,
    db: Session = Depends(get_db),
    user: User | None = Depends(optional_user),
    cfg: AppConfig = Depends(config),
    x_guest_phone: str | None = Header(None),
    x_order_token: str | None = Header(None),
    s: RestaurantSettings = Depends(settings),
    outbox: Outbox = Depends(get_outbox),
):
    order = db.get(Order, order_id)
    if order is None or not _can_view(order, user, x_guest_phone, x_order_token, cfg.jwt_secret):
        raise HTTPException(404, "order not found")
    if order.status is not Status.PENDING_PAYMENT:
        raise HTTPException(409, "this order doesn't need paying now")
    if order.total_pence <= 0:  # fully covered by an offer: nothing to charge, straight to the kitchen
        svc.mark_paid(db, outbox, order, s, utcnow())
        db.commit()
        return {"client_secret": None, "dev_mode": False, "amount_pence": 0, "free": True}
    try:
        result = payments.create_intent(order, cfg)
    except payments.PaymentsNotConfigured as e:
        raise HTTPException(503, str(e)) from None
    db.commit()
    return result


@router.post("/orders/{order_id}/dev-pay", response_model=OrderOut)
def dev_pay(
    order_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require(Role.MANAGER)),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    outbox: Outbox = Depends(get_outbox),
    at: datetime = Depends(now),
):
    """Testing only: mark an order paid without Stripe. Disabled in production."""
    if not cfg.dev_payments:
        raise HTTPException(404)
    order = db.get(Order, order_id)
    if order is None:
        raise HTTPException(404, "order not found")
    svc.mark_paid(db, outbox, order, s, at)
    db.commit()
    return order_out(order, s)


@router.post("/payments/stripe-webhook", include_in_schema=False)
async def stripe_webhook(
    request: Request,
    db: Session = Depends(get_db),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    outbox: Outbox = Depends(get_outbox),
    stripe_signature: str = Header(...),
):
    try:
        event = payments.parse_webhook(await request.body(), stripe_signature, cfg)
    except Exception as e:
        # Say why in the log (e.g. "secret missing" or "signature doesn't match"), never the secret itself.
        log.warning("Stripe webhook refused: %s: %s", type(e).__name__, str(e)[:200])
        raise HTTPException(400, "invalid webhook") from None
    log.info("Stripe webhook: %s", event["type"])
    if event["type"] == "payment_intent.succeeded":
        intent = event["data"]["object"]
        received, currency = intent.get("amount_received") or intent.get("amount") or 0, (intent.get("currency") or "").lower()
        order = db.scalar(select(Order).where(Order.stripe_payment_intent_id == intent["id"]))
        if order is not None:
            if currency != "gbp" or received < order.total_pence:
                # Never send food for less than the order costs (e.g. a changed or tampered payment).
                log.error("Stripe payment %s for order %s: got %s %s, order is %s GBP - not marked paid",
                          intent["id"], order.id, received, currency, order.total_pence)
            elif order.status is Status.CANCELLED and order.paid_at is None:
                # Paid after it was cancelled (e.g. payment screen left open): give the money back automatically.
                payments.refund_intent(intent["id"], cfg, f"late-{order.id}")
                log.warning("Order %s was cancelled before payment arrived: refunded", order.id)
            else:
                svc.mark_paid(db, outbox, order, s, utcnow())
                db.commit()
        elif currency == "gbp" and (intent.get("metadata") or {}).get("table_session_id"):
            from .dine_in import mark_table_paid_online

            mark_table_paid_online(db, outbox, int(intent["metadata"]["table_session_id"]), s, utcnow(), received)
            db.commit()
    return {"received": True}


@router.get("/orders/{order_id}", response_model=OrderOut)
def track_order(
    order_id: int,
    db: Session = Depends(get_db),
    user: User | None = Depends(optional_user),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    x_guest_phone: str | None = Header(None),
    x_order_token: str | None = Header(None),
):
    order = db.get(Order, order_id)
    if order is None or not _can_view(order, user, x_guest_phone, x_order_token, cfg.jwt_secret):
        raise HTTPException(404, "order not found")
    return order_out(order, s)


def receipt_text(order: Order, s: RestaurantSettings) -> str:
    """A plain receipt for email (the screens print a nicer one)."""
    from zoneinfo import ZoneInfo

    money = lambda p: f"£{p / 100:.2f}"  # noqa: E731
    paid = order.paid_at or order.created_at
    paid = (paid if paid.tzinfo else paid.replace(tzinfo=ZoneInfo("UTC"))).astimezone(ZoneInfo(s.timezone))
    lines = [s.legal_name or s.name, s.address, s.phone]
    if s.vat_number:
        lines.append(f"VAT number {s.vat_number}")
    lines += ["", f"Order #{order.id}  {paid:%d/%m/%Y %H:%M}", ""]
    for it in order.items:
        opts = ", ".join(o["name"] for o in (it.options or []))
        lines.append(f"{it.quantity} x {it.name}{f' ({opts})' if opts else ''}  {money(it.unit_price_pence * it.quantity)}")
        if it.notes:
            lines.append(f"    Note: {it.notes}")
    lines += ["", f"Subtotal  {money(order.subtotal_pence)}"]
    if order.discount_pence:
        lines.append(f"Offer  -{money(order.discount_pence)}")
    if order.delivery_fee_pence:
        lines.append(f"Delivery  {money(order.delivery_fee_pence)}")
    if order.tip_pence:
        lines.append(f"Tip  {money(order.tip_pence)}")
    lines += [f"TOTAL  {money(order.total_pence)}",
              f"Paid by {order.payment_method or 'card online'}" if order.paid_at else "Not paid yet"]
    if s.vat_number:
        lines.append("Prices include VAT where it applies.")
    lines += ["", "Thank you for choosing Pure Vegi!"]
    return "\n".join(lines)


@router.post("/orders/{order_id}/receipt", status_code=204)
def email_receipt(
    order_id: int,
    body: ReceiptIn,
    db: Session = Depends(get_db),
    user: User | None = Depends(optional_user),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    x_order_token: str | None = Header(None),
):
    """Email a receipt: staff to any address the customer gives at the till; customers to their own order."""
    from ..ratelimit import hit
    from ..services.notify import Sender

    order = db.get(Order, order_id)
    if order is None or not _can_view(order, user, None, x_order_token, cfg.jwt_secret):
        raise HTTPException(404, "order not found")
    if order.paid_at is None:
        raise HTTPException(409, "a receipt is available once the order is paid")
    hit(f"receipt:{order_id}", 5, 3600)  # no using this to spam someone
    to = (body.email or order.customer_email or (user.email if user and user.role == Role.CUSTOMER else None) or "").strip()
    if not to:
        raise HTTPException(422, "please type an email address")
    if not Sender(cfg).email(to, f"Your receipt for order #{order.id}", receipt_text(order, s)):
        raise HTTPException(503, "the receipt email couldn't be sent right now - please try again")
    return None


@router.post("/orders/{order_id}/test-pay", response_model=OrderOut)
def customer_test_pay(
    order_id: int,
    db: Session = Depends(get_db),
    user: User | None = Depends(optional_user),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    outbox: Outbox = Depends(get_outbox),
    at: datetime = Depends(now),
    x_order_token: str | None = Header(None),
):
    """Test mode only (no Stripe keys, PV_DEV_PAYMENTS=true): the customer's "pay" button marks the order paid.
    Refused in production and whenever Stripe is set up."""
    if not cfg.dev_payments or cfg.stripe_secret_key:
        raise HTTPException(404)
    order = db.get(Order, order_id)
    if order is None or not _can_view(order, user, None, x_order_token, cfg.jwt_secret):
        raise HTTPException(404, "order not found")
    svc.mark_paid(db, outbox, order, s, at)
    db.commit()
    return order_out(order, s)


@router.post("/orders/{order_id}/cancel", response_model=OrderOut)
def cancel_order(
    order_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    s: RestaurantSettings = Depends(settings),
    cfg: AppConfig = Depends(config),
    outbox: Outbox = Depends(get_outbox),
    at: datetime = Depends(now),
):
    """Customers can cancel until the kitchen accepts; staff until cooking starts."""
    order = db.get(Order, order_id)
    if order is None or not _can_view(order, user, None):
        raise HTTPException(404, "order not found")
    if user.role == Role.DRIVER:
        raise HTTPException(403, "drivers can't cancel orders - ask the kitchen")
    if user.role not in INSIDE_ROLES and order.status not in {Status.PENDING_PAYMENT, Status.PLACED}:
        raise HTTPException(409, "the kitchen has accepted this order - please call us")
    try:
        svc.move(db, outbox, order, Status.CANCELLED, user, s, at)
    except svc.OrderError as e:
        raise HTTPException(e.status_code, str(e)) from None
    payments.refund(order, cfg)
    db.commit()
    return order_out(order, s)


@router.get("/me/orders", response_model=list[OrderOut])
def my_orders(db: Session = Depends(get_db), user: User = Depends(current_user), s: RestaurantSettings = Depends(settings)):
    q = select(Order).options(*with_details()).where(Order.user_id == user.id)
    rows = db.scalars(q.order_by(Order.id.desc()).limit(50)).all()
    return [order_out(o, s) for o in rows]
