"""Request and response bodies."""

from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from .domain.identity import BadPhone, uk_phone
from .domain.order_flow import OrderType, Status
from .models import Role


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


def _phone(v: str | None) -> str | None:
    """Every phone number is stored one way (+447700900123), so one number can't hide behind spellings."""
    if v is None or not v.strip():
        return None
    try:
        return uk_phone(v)
    except BadPhone as e:
        raise ValueError(str(e)) from None


# --- Auth -------------------------------------------------------------------------


class RegisterIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    phone: str | None = Field(None, max_length=32)
    password: str = Field(min_length=8, max_length=200)
    marketing_opt_in: bool = False

    _p = field_validator("phone")(_phone)


class PasswordChangeIn(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=8, max_length=200)


class DeleteAccountIn(BaseModel):
    password: str = Field(max_length=200)


class ForgotIn(BaseModel):
    email: str = Field(max_length=254)


class ResetIn(BaseModel):
    token: str = Field(max_length=1000)
    password: str = Field(min_length=8, max_length=200)


class ReceiptIn(BaseModel):
    email: str | None = Field(None, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class DayReportIn(BaseModel):
    day: date
    password: str = Field(max_length=200)


class ReportIn(BaseModel):
    start: datetime
    end: datetime
    password: str = Field(max_length=200)


class StaffPasswordIn(BaseModel):
    password: str = Field(min_length=8, max_length=200)


class CustomerOut(ORM):
    id: int
    name: str
    email: str | None
    phone: str | None
    is_active: bool
    created_at: datetime
    orders: int = 0


class LoginIn(BaseModel):
    # Plain text on purpose: logging in only has to match a stored address.
    email: str = Field(max_length=254)
    password: str = Field(max_length=200)


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    role: Role


class UserOut(ORM):
    id: int
    name: str
    email: str | None
    phone: str | None
    role: Role
    loyalty_points: int
    is_active: bool


class StaffIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    phone: str | None = Field(None, max_length=32)
    password: str = Field(min_length=8, max_length=200)
    role: Role

    _p = field_validator("phone")(_phone)


class DeviceIn(BaseModel):
    push_token: str = Field(max_length=300)
    platform: str = Field(pattern="^(android|ios|web)$")


# --- Menu -------------------------------------------------------------------------


class OptionIO(ORM):
    id: int | None = None
    name: str
    price_pence: int = Field(0, ge=0)
    is_available: bool = True


class OptionGroupIO(ORM):
    id: int | None = None
    name: str
    min_choices: int = Field(0, ge=0)
    max_choices: int = Field(1, ge=1)
    shown_if: str | None = Field(None, max_length=80)  # offered only when this option (by name) is chosen
    options: list[OptionIO] = []


class MenuItemIn(BaseModel):
    category_id: int
    name: str = Field(max_length=120)
    description: str = ""
    price_pence: int = Field(ge=0)
    image_url: str | None = None
    model_3d_url: str | None = None
    is_vegan: bool = False
    spice_level: int = Field(0, ge=0, le=3)
    allergens: list[str] = []
    is_available: bool = True
    sort_order: int = 0
    option_groups: list[OptionGroupIO] = []


class MenuItemOut(ORM):
    id: int
    category_id: int
    name: str
    description: str
    price_pence: int
    image_url: str | None
    model_3d_url: str | None
    is_vegan: bool
    spice_level: int
    allergens: list[str]
    is_available: bool
    sort_order: int
    option_groups: list[OptionGroupIO]


class CategoryIn(BaseModel):
    name: str = Field(max_length=80)
    sort_order: int = 0
    is_active: bool = True


class CategoryOut(ORM):
    id: int
    name: str
    sort_order: int
    is_active: bool
    items: list[MenuItemOut] = []


# --- Delivery ---------------------------------------------------------------------


class Address(BaseModel):
    line1: str = Field(max_length=200)
    line2: str = ""
    postcode: str = Field(max_length=10)
    lat: float
    lng: float
    notes: str = ""


class SlotOut(BaseModel):
    start: datetime
    end: datetime
    label: str
    status: str  # free, few_left, booked
    remaining: int


class QuoteIn(BaseModel):
    lat: float
    lng: float


class QuoteOut(BaseModel):
    distance_miles: float
    fee_pence: int
    is_free: bool


# --- Orders -----------------------------------------------------------------------


class OrderItemIn(BaseModel):
    menu_item_id: int
    quantity: int = Field(ge=1, le=50)
    option_ids: list[int] = []
    notes: str = Field("", max_length=300)


class OrderCreate(BaseModel):
    type: OrderType
    items: list[OrderItemIn] = Field(min_length=1, max_length=100)
    customer_name: str = Field("", max_length=120)
    customer_phone: str = Field("", max_length=32)
    notes: str = Field("", max_length=500)
    tip_pence: int = Field(0, ge=0, le=10_000)  # up to £100
    promo_code: str | None = Field(None, max_length=40)
    # delivery (as soon as possible; slot_start is no longer used and is ignored)
    slot_start: datetime | None = None
    address: Address | None = None
    # dine-in: the signed token from the table's QR code
    table_token: str | None = None
    # set by the Pure Vegi app so guests get push updates for this order
    push_token: str | None = Field(None, max_length=300)
    # collection: a pick-up time from /collection/times (needed when we're closed; empty = as soon as possible)
    collect_at: datetime | None = None
    # table orders: "pay at the end" (open tab). The cashier approves it before it reaches the kitchen.
    pay_later: bool = False
    customer_email: str | None = Field(None, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    # "Does anyone in this order have a food allergy?" asked at checkout. The answer is kept on the order's timeline.
    # None = not asked (older app); True needs allergy_details.
    allergy: bool | None = None
    allergy_details: str = Field("", max_length=300)

    @field_validator("customer_phone")
    @classmethod
    def _tidy_phone(cls, v: str) -> str:
        return _phone(v) or ""

    @model_validator(mode="after")
    def _by_type(self) -> OrderCreate:
        if self.type is OrderType.DELIVERY and self.address is None:
            raise ValueError("delivery orders need an address")
        if self.type is OrderType.DINE_IN and not self.table_token:
            raise ValueError("dine-in orders need the table QR token")
        if self.allergy and not self.allergy_details.strip():
            raise ValueError("please tell us which food allergy, so the kitchen can check every dish")
        return self


class OrderItemOut(ORM):
    name: str
    quantity: int
    unit_price_pence: int
    options: list[dict]
    allergens: list[str]
    notes: str


class StatusEventOut(ORM):
    status: Status
    at: datetime
    note: str


class OrderOut(ORM):
    id: int
    type: OrderType
    status: Status
    customer_name: str
    customer_phone: str
    notes: str
    slot_start: datetime | None
    slot_end: datetime | None
    address: dict | None
    subtotal_pence: int
    discount_pence: int
    delivery_fee_pence: int
    tip_pence: int
    total_pence: int
    paid_at: datetime | None
    created_at: datetime
    items: list[OrderItemOut]
    events: list[StatusEventOut]
    ready_at: datetime | None = None
    arrive_by: datetime | None = None  # delivery: when the customer was told to expect it (updated by delays)
    promised_minutes: int | None = None
    extra_minutes: int = 0
    channel: str | None = None
    service: str | None = None
    payment_method: str | None = None
    table_number: str | None = None
    bill_later: bool | None = None  # table tab: paid at the end of the meal
    view_token: str | None = None  # only on the order-placed response: lets a guest track this order
    pay_code: str | None = None  # table orders: 4-digit code to pay at the till


class PaymentStart(BaseModel):
    client_secret: str | None
    dev_mode: bool
    amount_pence: int
    free: bool = False  # an offer covered the whole order: nothing to pay


class AcceptIn(BaseModel):
    prep_minutes: int | None = Field(None, ge=1, le=180)
    # The kitchen accepts but needs longer than usual (+5/+10/+15/+20/+30): the customer is told the later time.
    extra_minutes: int = Field(0, ge=0, le=180)


class DelayIn(BaseModel):
    minutes: int = Field(ge=1, le=120)


class RejectIn(BaseModel):
    reason: str = Field(max_length=200)


class TicketOut(BaseModel):
    order: OrderOut
    cook_at: datetime
    ready_at: datetime
    urgency: str  # waiting, ok, amber, red
    pre_order: bool


class LocationIn(BaseModel):
    lat: float
    lng: float


# --- Bookings ---------------------------------------------------------------------


class BookingIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=10, max_length=32)
    guests: int = Field(ge=1)

    _p = field_validator("phone")(_phone)
    booking_at: datetime
    table_id: int | None = None  # a table the customer picked; otherwise the best free one
    notes: str = Field("", max_length=500)
    email: str | None = Field(None, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")  # optional: updates by email too


class BookingOut(ORM):
    id: int
    name: str
    phone: str
    notes: str
    guests: int
    booking_at: datetime
    ends_at: datetime | None
    table_number: str | None = None
    created_at: datetime
    deposit_pence: int
    deposit_paid: bool
    refund_pence: int
    status: str
    table_id: int | None
    staff_message: str | None = None
    email: str | None = None
    view_token: str | None = None  # lets a guest follow their request without an account


class FreeTable(BaseModel):
    id: int
    number: str
    seats: int


class BookingTimeOut(BaseModel):
    start: datetime
    tables_left: int
    tables: list[FreeTable]  # up to 3 best-fitting free tables


class BookingStatusIn(BaseModel):
    status: str = Field(pattern="^(confirmed|declined|cancelled|no_show)$")
    message: str = Field("", max_length=500)  # optional note to the customer, e.g. "Yes, we'll have a cake ready"


class BookingMessageIn(BaseModel):
    message: str = Field(min_length=1, max_length=500)


class BillOut(BaseModel):
    table_number: str
    orders: list[OrderOut]
    total_pence: int
    deposit_pence: int
    due_pence: int
    table_session_id: int | None = None
    paid: bool = False
    pay_at_till: bool = False
    payment_method: str | None = None
    waiting_approval: int = 0  # the guest's pay-at-the-end orders the cashier hasn't approved yet


class TableIn(BaseModel):
    number: str = Field(max_length=16)
    seats: int = Field(4, ge=1)


class TableOut(ORM):
    id: int
    number: str
    seats: int
    is_active: bool
    qr_url: str | None = None


# --- Offers -----------------------------------------------------------------------


class PromotionIO(ORM):
    id: int | None = None
    name: str
    code: str | None = None
    kind: str = Field(pattern="^(percent|amount|free_delivery)$")
    value: int = Field(0, ge=0)
    min_spend_pence: int = Field(0, ge=0)
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    max_uses: int | None = Field(None, ge=1)
    uses: int = 0  # read-only: how many paid orders used it
    is_active: bool = True
    once_per_customer: bool | None = False  # one use per phone number / account (e.g. "10% off your first order")


class WebPushKeys(BaseModel):
    p256dh: str = Field(max_length=200)
    auth: str = Field(max_length=100)


class WebPushIn(BaseModel):
    """A browser's push subscription, optionally tied to an order or booking it is following."""

    endpoint: str = Field(max_length=1000, pattern=r"^https://")
    keys: WebPushKeys
    order_id: int | None = None
    order_token: str | None = None
    booking_id: int | None = None
    booking_token: str | None = None


class NotifyTestIn(BaseModel):
    email: str | None = None
    phone: str | None = Field(None, max_length=32)


class TillOrderIn(BaseModel):
    """A sale at the front counter: staff take card (on their own card machine) or cash, then complete it."""

    items: list[OrderItemIn] = Field(min_length=1, max_length=100)
    # "delivery" = a phone order: the customer's name, phone and address are needed
    service: str = Field("takeaway", pattern="^(takeaway|eat_in|delivery|collection)$")
    payment_method: str | None = Field(None, pattern="^(card|cash)$")  # empty only when it goes on a table's bill
    customer_name: str = Field("", max_length=120)
    customer_phone: str = Field("", max_length=32)
    address: Address | None = None
    # Eat in at a table: the order joins that table's bill (with anything they order from the QR code)
    table_id: int | None = None
    pay_later: bool = False  # add to the table's bill, pay at the end of the meal
    notes: str = Field("", max_length=500)
    cash_given_pence: int | None = Field(None, ge=0)
    discount_pence: int = Field(0, ge=0)
    # Staff ask "any food allergy?" at the counter and on the phone, as on the website.
    allergy: bool | None = None
    allergy_details: str = Field("", max_length=300)

    @model_validator(mode="after")
    def _allergy(self) -> TillOrderIn:
        if self.allergy and not self.allergy_details.strip():
            raise ValueError("please write which food allergy, so the kitchen can check every dish")
        return self


class TablePaidIn(BaseModel):
    payment_method: str = Field("card", pattern="^(card|cash|online|closed)$")  # closed: nothing to pay, guests left


class BusyTimeIn(BaseModel):
    extra_minutes: int = Field(ge=0, le=180)
    tell_customers: bool = True


class TableTabOut(BaseModel):
    """An open table on the till screen."""

    table_session_id: int
    table_number: str
    orders: int
    total_pence: int
    due_pence: int
    pay_at_till: bool
    opened_at: datetime | None = None
    waiting_approval: int = 0
