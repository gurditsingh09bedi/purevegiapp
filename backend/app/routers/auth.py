from datetime import datetime

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import AppConfig
from ..db import get_db
from ..deps import config, current_user, now
from ..domain.identity import email_key, is_disposable, password_problem, password_stamp
from ..models import Device, Notification, User
from ..ratelimit import client_ip, hit, limit, note
from ..schemas import DeleteAccountIn, DeviceIn, ForgotIn, LoginIn, PasswordChangeIn, RegisterIn, ResetIn, TokenOut, UserOut
from ..security import create_token, decode_token, hash_password, verify_password
from ..services.notify import Sender

router = APIRouter(prefix="/auth", tags=["auth"])


def _token(user: User, cfg: AppConfig) -> TokenOut:
    # "pw": a fingerprint of the password, so changing it logs out every other phone and computer.
    token = create_token(str(user.id), cfg.jwt_secret, cfg.jwt_minutes, pw=password_stamp(user.password_hash))
    return TokenOut(access_token=token, role=user.role)


_DUMMY_HASH = hash_password("not-a-real-password")


def find_duplicate(db: Session, email: str | None, phone: str | None, skip_id: int | None = None) -> str | None:
    """Why this email/phone can't have another account, or None. One account per inbox and per phone number."""
    if email:
        key = email_key(email)
        q = select(User).where(or_(User.email == email.lower(), User.email_key == key))
        if any(u.id != skip_id for u in db.scalars(q)):
            return "an account with this email already exists - please log in, or reset your password"
    if phone and any(u.id != skip_id for u in db.scalars(select(User).where(User.phone == phone))):
        return "an account with this phone number already exists - please log in, or reset your password"
    return None


@router.post("/register", response_model=TokenOut, status_code=201, dependencies=[Depends(limit("register", 10, 3600))])
def register(body: RegisterIn, db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    email = body.email.lower()
    if is_disposable(email):
        raise HTTPException(422, "please use your normal email address (throwaway inboxes can't be used)")
    if problem := password_problem(body.password, email, body.name):
        raise HTTPException(422, problem)
    if dup := find_duplicate(db, email, body.phone):
        raise HTTPException(409, dup)
    user = User(
        name=body.name.strip(),
        email=email,
        email_key=email_key(email),
        phone=body.phone,
        password_hash=hash_password(body.password),
        marketing_opt_in=body.marketing_opt_in,
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:  # two sign-ups with the same details at the same moment
        db.rollback()
        raise HTTPException(409, "an account with these details already exists - please log in") from None
    return _token(user, cfg)


@router.post("/password", response_model=TokenOut)
def change_password(body: PasswordChangeIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db),
                    cfg: AppConfig = Depends(config)):
    """Change your own password. Every other device is logged out; this one gets a fresh login."""
    hit(f"password-change:{user.id}", 10, 900)
    if not user.password_hash or not verify_password(body.current_password, user.password_hash):
        note("login_failed", f"{user.email} (change password) from {client_ip(request)}")
        raise HTTPException(403, "your current password isn't right")
    if problem := password_problem(body.new_password, user.email or "", user.name):
        raise HTTPException(422, problem)
    user.password_hash = hash_password(body.new_password)
    db.commit()
    return _token(user, cfg)


@router.post("/delete-account", status_code=204)
def delete_account(body: DeleteAccountIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """UK GDPR right to erasure: a customer deletes their own account. Their name, email, phone and saved
    addresses are wiped; the orders stay (without their details) because the law needs sales records for tax."""
    from ..models import Order, Role, WebPushSubscription

    hit(f"delete-account:{user.id}", 5, 900)
    if user.role != Role.CUSTOMER:
        raise HTTPException(403, "staff logins are removed by the owner")
    if not user.password_hash or not verify_password(body.password, user.password_hash):
        raise HTTPException(403, "that password isn't right")
    for o in db.scalars(select(Order).where(Order.user_id == user.id)):
        o.customer_name, o.customer_phone, o.customer_email, o.push_token = "Deleted customer", "", None, None
        if o.address:
            o.address = {"line1": "(deleted)", "postcode": (o.address.get("postcode") or "")[:4].strip()}
        o.notes = ""
        o.user_id = None
    db.execute(Device.__table__.delete().where(Device.user_id == user.id))
    db.execute(Notification.__table__.delete().where(Notification.user_id == user.id))
    db.execute(WebPushSubscription.__table__.delete().where(WebPushSubscription.user_id == user.id))
    user.name, user.email, user.email_key, user.phone = "Deleted customer", None, None, None
    user.password_hash, user.is_active, user.marketing_opt_in = None, False, False
    db.commit()
    note("account_deleted", f"user {user.id} from {client_ip(request)}")
    return None


@router.post("/forgot", status_code=204)
def forgot_password(body: ForgotIn, request: Request, db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    """Emails a reset link (valid 30 minutes, works once). Always answers the same, so nobody can use it to
    find out who has an account."""
    hit(f"forgot-ip:{client_ip(request)}", 10, 3600)
    email = body.email.strip().lower()
    try:
        hit(f"forgot-email:{email}", 3, 3600)
    except HTTPException:
        return None
    user = db.scalar(select(User).where(or_(User.email == email, User.email_key == email_key(email))))
    if user is None or not user.is_active or not user.email:
        return None
    token = create_token(str(user.id), cfg.jwt_secret, 30, kind="reset", pw=password_stamp(user.password_hash))
    # The link opens the website the customer asked from (the test website while testing), else the live one.
    origin = (request.headers.get("origin") or "").rstrip("/")
    ok_origin = origin.startswith("https://") and (origin in cfg.allowed_origins or not cfg.is_prod)
    site = origin if ok_origin else (cfg.site_url.rstrip("/") or "https://purevegi.store")
    Sender(cfg).email(user.email, "Reset your password",
                      f"Hi {user.name}, tap the button to choose a new password. The link works once, for 30 minutes.\n"
                      "If you didn't ask for this, you can ignore this email: your password stays the same.",
                      link=f"{site}/reset?t={token}")
    return None


@router.post("/reset", status_code=204)
def reset_password(body: ResetIn, request: Request, db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    hit(f"reset-ip:{client_ip(request)}", 20, 3600)
    try:
        payload = decode_token(body.token, cfg.jwt_secret, kind="reset")
    except jwt.PyJWTError:
        raise HTTPException(400, "this reset link has expired - please ask for a new one") from None
    user = db.get(User, int(payload["sub"]))
    # The fingerprint must still match: a link stops working once it (or any other) password change is used.
    if user is None or not user.is_active or payload.get("pw") != password_stamp(user.password_hash):
        raise HTTPException(400, "this reset link has already been used - please ask for a new one")
    if problem := password_problem(body.password, user.email or "", user.name):
        raise HTTPException(422, problem)
    user.password_hash = hash_password(body.password)
    db.commit()
    return None


@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db), cfg: AppConfig = Depends(config)):
    # Password guessing: 60 tries per 10 min from one address, and 10 per 15 min for one account.
    hit(f"login-ip:{client_ip(request)}", 60, 600)
    email = body.email.strip().lower()
    # Count on the normalised address: 'owner+1@...', ' OWNER@...' and 'o.wner@gmail' all reach the same account,
    # so they must share one counter (before, each spelling got 10 fresh tries).
    hit(f"login-email:{email_key(email)}", 10, 900)
    user = db.scalar(select(User).where(User.email == email)) or db.scalar(select(User).where(User.email_key == email_key(email)))
    if user is not None:
        hit(f"login-user:{user.id}", 10, 900)  # and per account, however the email was written
    if not user or not user.password_hash:
        verify_password(body.password, _DUMMY_HASH)  # same time taken, so nobody learns which emails exist
    if not user or not user.password_hash or not verify_password(body.password, user.password_hash):
        note("login_failed", f"{body.email.lower()} from {client_ip(request)}")
        raise HTTPException(401, "wrong email or password")
    if not user.is_active:
        note("login_disabled", f"{body.email.lower()} from {client_ip(request)}")
        raise HTTPException(403, "this account is disabled")
    return _token(user, cfg)


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user)):
    return user


@router.post("/devices", status_code=204)
def register_device(body: DeviceIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The app sends its push token after login so notifications reach the phone."""
    device = db.scalar(select(Device).where(Device.push_token == body.push_token))
    if device:
        device.user_id, device.platform = user.id, body.platform
    else:
        db.add(Device(user_id=user.id, push_token=body.push_token, platform=body.platform))
    db.commit()


@router.get("/notifications")
def my_notifications(user: User = Depends(current_user), db: Session = Depends(get_db), at: datetime = Depends(now)):
    """In-app inbox, including the Google review prompt once it is due."""
    rows = db.scalars(
        select(Notification)
        .where(Notification.user_id == user.id, Notification.send_at <= at)
        .order_by(Notification.send_at.desc())
        .limit(50)
    ).all()
    return [
        {"id": n.id, "order_id": n.order_id, "kind": n.kind, "title": n.title, "body": n.body,
         "link": n.link, "at": n.send_at, "read": n.read_at is not None}
        for n in rows
    ]
