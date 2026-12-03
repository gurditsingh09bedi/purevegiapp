"""Pure Vegi API. Run with: uvicorn app.main:app --reload"""

from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect, text

from . import models  # noqa: F401  (registers tables)
from .config import get_config
from .db import Base, get_engine
from .realtime import hub, keepalive
from .routers import admin, auth, dine_in, monitor, orders, public, push, staff, transfer
from .security import decode_token


def _add_missing_columns(engine) -> None:
    """Add columns that are new in the code to an existing database.
    (create_all makes new tables but never changes existing ones.) Only optional columns, never drops anything."""
    insp = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if not insp.has_table(table.name):
                continue
            have = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name not in have and col.nullable:
                    conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN {col.name} {col.type.compile(engine.dialect)}'))


def _apply_upgrades() -> None:
    """One-off data changes (new sauces, new delivery hours...), each applied once. See app/upgrades.py."""
    from . import upgrades
    from .db import get_db

    db = next(get_db())
    try:
        done = upgrades.apply(db)
        if done:
            print(f"Applied upgrades: {', '.join(done)}")
    except Exception as e:  # never stop the API from starting over this
        db.rollback()
        print(f"(upgrades skipped: {e})")
    finally:
        db.close()


def _first_owner() -> None:
    """A brand-new live server: make settings, the menu, tables and the owner login from PV_OWNER_EMAIL /
    PV_OWNER_PASSWORD. Does nothing once an owner exists (later password changes happen in the app)."""
    from sqlalchemy import select

    from . import seed
    from .db import get_db
    from .models import Role, User

    cfg = get_config()
    if not (cfg.owner_email and cfg.owner_password):
        return
    db = next(get_db())
    try:
        has_owner = db.scalar(select(User).where(User.role == Role.OWNER))
    finally:
        db.close()
    if not has_owner:
        seed.run(cfg.owner_email, cfg.owner_password)
        print(f"Made the owner login {cfg.owner_email}, the menu and tables 1-10")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # New tables and new (optional) columns are added by themselves, on the live server too.
    engine = get_engine()
    Base.metadata.create_all(engine)
    _add_missing_columns(engine)
    _apply_upgrades()
    _first_owner()
    if get_config().worker_in_api:
        import threading

        from .worker import main as worker_loop

        threading.Thread(target=worker_loop, name="notifications", daemon=True).start()
    yield


_prod = get_config().is_prod
# The interactive API docs are handy in testing but tell attackers every endpoint: off when live.
app = FastAPI(title="Pure Vegi API", version="0.1.0", lifespan=lifespan,
              docs_url=None if _prod else "/docs", redoc_url=None, openapi_url=None if _prod else "/openapi.json")


@app.middleware("http")
async def security_headers(request, call_next):
    """Standard protective headers on every API response."""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)")
    if _prod:
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    if request.url.path.startswith(("/auth", "/admin", "/orders", "/me", "/till", "/kitchen", "/driver", "/tables")):
        response.headers.setdefault("Cache-Control", "no-store")
    return response
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_config().allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # so the owner's Security monitor can see the protective headers from another address
    expose_headers=["X-Content-Type-Options", "X-Frame-Options", "Strict-Transport-Security", "Referrer-Policy"],
)

for r in (public, auth, orders, staff, dine_in, admin, monitor, push, transfer):
    app.include_router(r.router)


@app.get("/health")
def health():
    return {"ok": True}


# --- Live updates ------------------------------------------------------------------


def _staff_from_token(token: str | None, roles=None) -> None:
    from .db import get_db
    from .models import STAFF_ROLES, User

    roles = roles or STAFF_ROLES

    try:
        payload = decode_token(token or "", get_config().jwt_secret)
    except Exception:
        raise WebSocketException(status.WS_1008_POLICY_VIOLATION) from None
    db = next(get_db())
    try:
        from .domain.identity import password_stamp

        user = db.get(User, int(payload["sub"]))
        if user is not None and payload.get("pw") != password_stamp(user.password_hash):
            user = None
        if user is None or not user.is_active or user.role not in roles:
            raise WebSocketException(status.WS_1008_POLICY_VIOLATION)
    finally:
        db.close()


@app.websocket("/ws/kitchen")
async def ws_kitchen(ws: WebSocket, token: str | None = None):
    """Kitchen screen and front of house: every order change, pauses, table closes. Not for drivers."""
    from .models import INSIDE_ROLES

    _staff_from_token(token, INSIDE_ROLES)
    await hub.join("kitchen", ws)
    await keepalive(ws, "kitchen")


@app.websocket("/ws/drivers")
async def ws_drivers(ws: WebSocket, token: str | None = None):
    _staff_from_token(token)
    await hub.join("drivers", ws)
    await keepalive(ws, "drivers")


def _may_follow_order(order_id: int, token: str | None) -> None:
    """Only the customer (order tracking token or their login) or staff may follow an order:
    the channel carries the driver's live position."""
    from .db import get_db
    from .domain.order_flow import OrderType
    from .models import INSIDE_ROLES, Order, Role, User

    secret = get_config().jwt_secret
    try:
        payload = decode_token(token or "", secret, kind="order")
        if payload["sub"] == str(order_id):
            return
    except Exception:
        pass
    try:
        payload = decode_token(token or "", secret)
    except Exception:
        raise WebSocketException(status.WS_1008_POLICY_VIOLATION) from None
    db = next(get_db())
    try:
        from .domain.identity import password_stamp

        user = db.get(User, int(payload["sub"]))
        if user is not None and payload.get("pw") != password_stamp(user.password_hash):
            user = None
        order = db.get(Order, order_id)
        driver_ok = user is not None and user.role == Role.DRIVER and order is not None and order.type == OrderType.DELIVERY
        allowed = user is not None and order is not None and (user.role in INSIDE_ROLES or driver_ok or order.user_id == user.id)
        if not allowed or not user.is_active:
            raise WebSocketException(status.WS_1008_POLICY_VIOLATION)
    finally:
        db.close()


@app.websocket("/ws/orders/{order_id}")
async def ws_order(ws: WebSocket, order_id: int, token: str | None = None):
    """A customer's tracking screen: status changes and the driver's position.
    Needs the order's tracking token (or the customer's / staff login) as ?token=."""
    _may_follow_order(order_id, token)
    channel = f"order:{order_id}"
    await hub.join(channel, ws)
    await keepalive(ws, channel)
