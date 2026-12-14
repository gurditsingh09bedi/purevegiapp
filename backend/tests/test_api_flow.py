"""End-to-end API tests: delivery as soon as possible (Fri-Sun 5-10pm), collection, till sales and table bills."""

import typing
from datetime import UTC, datetime, timedelta

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("sqlalchemy")

from fastapi.testclient import TestClient

FROZEN = datetime(2026, 10, 2, 12, 0, tzinfo=UTC)  # Friday 1 pm in London (BST): open, not delivering yet
EVENING = datetime(2026, 10, 2, 17, 0, tzinfo=UTC)  # Friday 6 pm: delivering
ADDRESS = {"line1": "1 Test St", "postcode": "B21 9AA", "lat": 52.5163, "lng": -1.9310}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("PV_DATABASE_URL", f"sqlite:///{tmp_path}/test.db")
    monkeypatch.setenv("PV_DEV_PAYMENTS", "true")
    monkeypatch.setenv("PV_JWT_SECRET", "test-secret-that-is-long-enough-for-hs256-signing")
    from app import config, db, deps, seed

    config.get_config.cache_clear()
    from app import ratelimit

    ratelimit.reset_all()
    db.init_engine()
    seed.run("owner@purevegi.co.uk", "owner-pass-123")
    from app.main import app

    app.dependency_overrides[deps.now] = lambda: FROZEN
    with TestClient(app) as c:
        # Table booking is switched off for now; its tests switch it back on.
        c.patch("/admin/settings", headers=login(c, "owner@purevegi.co.uk", "owner-pass-123"), json={"bookings_enabled": True})
        yield c
    app.dependency_overrides.clear()


def plain_item(c):
    """A dish with no required choices (e.g. a side), for tests that don't care which."""
    return next(i["id"] for cat in c.get("/menu").json() for i in cat["items"]
                if i["is_available"] and not any(g["min_choices"] for g in i["option_groups"]))


def at_time(when):
    from app import deps
    from app.main import app

    app.dependency_overrides[deps.now] = lambda: when


def login(c, email, pw):
    r = c.post("/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_delivery_asap_to_review_prompt(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    r = c.patch("/admin/settings", headers=owner,
                json={"google_review_url": "https://g.page/r/purevegi/review", "review_prompt_delay_minutes": 0})
    assert r.status_code == 200, r.text
    for role in ("kitchen", "driver"):
        r = c.post("/admin/staff", headers=owner, json={"name": role, "email": f"{role}@purevegi.co.uk",
                                                        "password": "staff-pass-123", "role": role})
        assert r.status_code == 201, r.text
    chef, driver = login(c, "kitchen@purevegi.co.uk", "staff-pass-123"), login(c, "driver@purevegi.co.uk", "staff-pass-123")
    r = c.post("/auth/register", json={"name": "Aman", "email": "aman@purevegi.co.uk", "phone": "07700900001",
                                       "password": "customer-123"})
    me = {"Authorization": f"Bearer {r.json()['access_token']}"}
    body = {"type": "delivery", "items": [{"menu_item_id": plain_item(c), "quantity": 2}], "address": ADDRESS}

    # 1pm Friday: open for collection, but delivery only runs 5pm-10pm
    r = c.post("/orders", headers=me, json=body)
    assert r.status_code == 409 and "Fri-Sun 5pm-10pm" in r.json()["detail"], r.text
    info = c.get("/restaurant").json()["delivery"]
    assert info["open_now"] is False and info["next_open"].startswith("2026-10-02T17:00") and info["minutes"] == 45

    at_time(EVENING)
    r = c.post("/orders", headers=me, json=body)
    assert r.status_code == 201, r.text
    order = r.json()
    assert order["status"] == "pending_payment" and order["delivery_fee_pence"] == 0 and order["slot_start"] is None
    paid = c.post(f"/orders/{order['id']}/dev-pay", headers=owner).json()
    assert paid["status"] == "placed" and paid["payment_method"] == "online"
    assert datetime.fromisoformat(paid["arrive_by"]).replace(tzinfo=UTC) == EVENING + timedelta(minutes=45)

    queue = c.get("/kitchen/queue", headers=chef).json()
    assert queue[0]["order"]["id"] == order["id"] and queue[0]["pre_order"] is False

    oid = order["id"]
    ok = c.post(f"/kitchen/orders/{oid}/accept", headers=chef, json={"extra_minutes": 15}).json()
    assert ok["status"] == "accepted"  # kitchen needs 15 min more than usual: customer told 7pm, not 6:45
    assert datetime.fromisoformat(ok["arrive_by"]).replace(tzinfo=UTC) == EVENING + timedelta(minutes=60)
    late = c.post(f"/kitchen/orders/{oid}/delay", headers=chef, json={"minutes": 10}).json()
    assert datetime.fromisoformat(late["arrive_by"]).replace(tzinfo=UTC) == EVENING + timedelta(minutes=70)
    assert c.post(f"/kitchen/orders/{oid}/start", headers=chef).json()["status"] == "preparing"
    assert c.post(f"/kitchen/orders/{oid}/ready", headers=chef).json()["status"] == "ready"
    assert c.post(f"/driver/orders/{oid}/picked-up", headers=driver).json()["status"] == "out_for_delivery"
    done = c.post(f"/driver/orders/{oid}/delivered", headers=driver).json()
    assert [e["status"] for e in done["events"]] == [
        "pending_payment", "placed", "accepted", "accepted", "preparing", "ready", "out_for_delivery", "delivered"]

    notes = c.get("/auth/notifications", headers=me).json()
    assert "review_prompt" in [n["kind"] for n in notes]
    assert any(n["kind"] == "delay" for n in notes)


def test_busy_night_adds_time_for_new_and_waiting_customers(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    body = {"type": "delivery", "customer_name": "A", "customer_phone": "07700900002",
            "items": [{"menu_item_id": plain_item(c), "quantity": 1}], "address": ADDRESS}
    first = c.post("/orders", json=body).json()
    c.post(f"/orders/{first['id']}/test-pay", headers={"X-Order-Token": first["view_token"]})
    r = c.post("/kitchen/busy-time", headers=owner, json={"extra_minutes": 15, "tell_customers": True}).json()
    assert r == {"busy_extra_minutes": 15, "delivery_minutes": 60, "customers_told": 1}
    assert c.get("/restaurant").json()["delivery"]["minutes"] == 60
    again = c.get(f"/orders/{first['id']}", headers={"X-Order-Token": first["view_token"]}).json()
    assert datetime.fromisoformat(again["arrive_by"]).replace(tzinfo=UTC) == EVENING + timedelta(minutes=60)
    second = c.post("/orders", json=body).json()
    assert second["promised_minutes"] == 60
    assert c.post("/kitchen/busy-time", headers=owner, json={"extra_minutes": 0}).json()["delivery_minutes"] == 45


def test_beyond_two_miles_costs_two_pounds(client):
    r = client.post("/delivery/quote", json={"lat": 52.5463, "lng": -1.9310})
    assert r.json()["fee_pence"] == 200


def test_guest_orders_pays_in_test_mode_and_tracks_with_token(client):
    c = client
    at_time(EVENING)
    body = {"type": "delivery", "customer_name": "Guest", "customer_phone": "07700900003",
            "items": [{"menu_item_id": plain_item(c), "quantity": 1}], "address": ADDRESS}
    placed = c.post("/orders", json=body).json()
    token = {"X-Order-Token": placed["view_token"]}
    assert c.get(f"/orders/{placed['id']}").status_code == 404
    assert c.get(f"/orders/{placed['id']}", headers=token).json()["status"] == "pending_payment"
    assert c.post(f"/orders/{placed['id']}/test-pay", headers=token).json()["status"] == "placed"


def test_till_sale_card_or_cash_goes_to_kitchen(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    item = plain_item(c)
    r = c.post("/till/orders", headers=owner, json={"items": [{"menu_item_id": item, "quantity": 2}],
                                                    "service": "takeaway", "payment_method": "card"})
    assert r.status_code == 201, r.text
    sale = r.json()
    assert sale["status"] == "placed" and sale["paid_at"] and sale["channel"] == "till" and sale["payment_method"] == "card"
    assert any(t["order"]["id"] == sale["id"] for t in c.get("/kitchen/queue", headers=owner).json())
    cash = {"items": [{"menu_item_id": item, "quantity": 1}], "service": "eat_in", "payment_method": "cash"}
    assert c.post("/till/orders", headers=owner, json={**cash, "cash_given_pence": 1}).status_code == 400
    assert c.post("/till/orders", headers=owner, json={**cash, "cash_given_pence": 5000}).json()["customer_name"] == "Eat in"
    assert c.post("/till/orders", json=cash).status_code == 401  # staff only
    when = {"start": "2026-10-01T00:00:00Z", "end": "2026-10-03T00:00:00Z"}
    # Takings are private: the owner's password is needed every time
    assert c.post("/admin/reports/payments", headers=owner, json={**when, "password": "guess"}).status_code == 403
    assert c.post("/admin/reports/payments", json={**when, "password": "owner-pass-123"}).status_code == 401
    report = c.post("/admin/reports/payments", headers=owner, json={**when, "password": "owner-pass-123"}).json()
    assert {r["method"] for r in report} == {"card", "cash"}


def test_table_order_is_paid_first_online_or_at_the_till(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    tables = c.get("/admin/tables", headers=owner).json()
    qr1, qr2 = (t["qr_url"].split("/t/")[1] for t in tables[:2])
    item = plain_item(c)

    def order(qr):
        r = c.post("/orders", json={"type": "dine_in", "table_token": qr, "items": [{"menu_item_id": item, "quantity": 1}]})
        assert r.status_code == 201, r.text
        return r.json()

    def in_kitchen(oid):
        return any(t["order"]["id"] == oid for t in c.get("/kitchen/queue", headers=owner).json())

    # Table 1 pays online from the phone
    online = order(qr1)
    assert online["status"] == "pending_payment" and len(online["pay_code"]) == 4
    assert not in_kitchen(online["id"])
    paid = c.post(f"/orders/{online['id']}/test-pay", headers={"X-Order-Token": online["view_token"]}).json()
    assert paid["status"] == "placed" and paid["payment_method"] == "online" and in_kitchen(online["id"])

    # Table 2 pays at the till with its 4-digit code
    till = order(qr2)
    code = till["pay_code"]
    assert [o["id"] for o in c.get("/till/waiting", headers=owner).json()] == [till["id"]]
    seen = c.get(f"/till/pay-code/{code}", headers=owner).json()
    assert seen["id"] == till["id"] and seen["table_number"] == "2"
    done = c.post(f"/till/pay-code/{code}/paid", headers=owner, json={"payment_method": "cash"}).json()
    assert done["status"] == "placed" and done["payment_method"] == "cash" and in_kitchen(till["id"])
    assert c.get(f"/till/pay-code/{code}", headers=owner).status_code == 404  # used
    assert c.get("/till/waiting", headers=owner).json() == []

    # Both tables are eating, nothing left to pay; staff close the table when guests leave
    tabs = c.get("/till/tables", headers=owner).json()
    assert {t["table_number"] for t in tabs} == {"1", "2"} and all(t["due_pence"] == 0 for t in tabs)
    r = c.post(f"/tables/sessions/{tabs[0]['table_session_id']}/paid", headers=owner, json={"payment_method": "closed"})
    assert r.status_code == 204 and len(c.get("/till/tables", headers=owner).json()) == 1


def test_sauces_up_to_two_on_wraps(client):
    c = client
    menu = c.get("/menu").json()
    wrap = next(i for cat in menu if cat["name"] == "Wraps" for i in cat["items"])
    sauces = next(g for g in wrap["option_groups"] if g["name"] == "Sauces (choose up to 2)")
    assert sauces["max_choices"] == 2 and [o["name"] for o in sauces["options"]][:2] == ["Hot chilli", "Sweet chilli"]
    bread = next(g for g in wrap["option_groups"] if g["name"] == "Wrap")["options"][0]["id"]
    three = [o["id"] for o in sauces["options"][:3]]

    def order(ids):
        return c.post("/orders", json={"type": "collection", "customer_name": "T", "customer_phone": "07700900111",
                                       "items": [{"menu_item_id": wrap["id"], "quantity": 1, "option_ids": [bread, *ids]}]})

    assert order(three[:2]).status_code == 201
    assert order(three).status_code == 400


def test_table_qr_lookup(client):
    owner = login(client, "owner@purevegi.co.uk", "owner-pass-123")
    qr = client.get("/admin/tables", headers=owner).json()[0]["qr_url"].split("/t/")[1]
    assert client.get(f"/tables/qr/{qr}").json()["table_number"] == "1"
    assert client.get("/tables/qr/nonsense").status_code == 404


def test_tables_edit_and_delete(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    assert c.post("/admin/tables", headers=owner, json={"number": "1", "seats": 2}).status_code == 409  # taken
    t = c.post("/admin/tables", headers=owner, json={"number": "Window", "seats": 2}).json()
    assert t["qr_url"].startswith("/t/")
    assert c.put(f"/admin/tables/{t['id']}", headers=owner, json={"number": "W1", "seats": 6}).json()["seats"] == 6
    assert c.delete(f"/admin/tables/{t['id']}", headers=owner).status_code == 204
    assert all(x["number"] != "W1" for x in c.get("/admin/tables", headers=owner).json())
    qr = t["qr_url"].split("/t/")[1]
    assert c.get(f"/tables/qr/{qr}").status_code == 404  # its QR code stops working


def test_table_bookings_never_clash(client):
    """Seed has 10 tables of 4. The 11th booking at 7pm is refused with other free times."""
    c = client
    seven = "2026-10-02T19:00:00+01:00"
    avail = c.get("/bookings/availability", params={"day": "2026-10-02", "guests": 4}).json()
    slot = next(a for a in avail if datetime.fromisoformat(a["start"]) == datetime.fromisoformat(seven))
    assert slot["tables_left"] == 10 and len(slot["tables"]) == 3
    tables = set()
    for i in range(10):
        r = c.post("/bookings", json={"name": f"Guest {i}", "phone": "07700900111", "guests": 4, "booking_at": seven})
        assert r.status_code == 201, r.text
        assert r.json()["status"] == "pending"  # a request until staff accept it, but the table is already held
        tables.add(r.json()["table_number"])
    assert len(tables) == 10  # every booking got its own table
    r = c.post("/bookings", json={"name": "Late", "phone": "07700900111", "guests": 4, "booking_at": seven})
    assert r.status_code == 409
    alts = r.json()["detail"]["alternatives"]
    # A 90-minute booking at 7pm blocks starts from 5:31pm to 8:29pm; 5:30pm ends exactly at 7pm, so it is free.
    assert [a[11:16] for a in alts] == ["17:00", "17:30", "20:30"]
    after = c.get("/bookings/availability", params={"day": "2026-10-02", "guests": 4}).json()
    full = [a for a in after if a["tables_left"] == 0]
    assert full  # 6pm-8pm show as full

    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    listed = c.get("/bookings", params={"day": "2026-10-02"}, headers=owner).json()
    assert len(listed) == 10 and listed[0]["table_number"]


def _texts(booking_id):
    from app import db
    from app.models import Notification

    with db._SessionLocal() as s:
        return [n.body for n in s.query(Notification).filter(Notification.booking_id == booking_id).order_by(Notification.id)]


def test_booking_request_waits_for_staff_then_customer_is_told(client):
    """Request -> staff accept with a note about the special request -> the customer sees it and is texted."""
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    body = {"name": "Gurdit", "phone": "07778233556", "guests": 4, "booking_at": "2026-10-02T17:00:00+01:00",
            "notes": "Parents visiting from India, could you arrange a cake? I'll pay extra"}
    r = c.post("/bookings", json=body)
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["status"] == "pending" and b["view_token"]
    assert "will confirm shortly" in _texts(b["id"])[0]
    guest = {"X-Booking-Token": b["view_token"]}

    assert c.get(f"/bookings/{b['id']}").status_code == 404  # no token, no peeking
    assert c.get(f"/bookings/{b['id']}", headers={"X-Booking-Token": "nope"}).status_code == 404
    assert c.get(f"/bookings/{b['id']}", headers=guest).json()["status"] == "pending"
    assert c.post(f"/bookings/{b['id']}/seat", headers=owner).status_code == 409  # accept first
    waiting = c.get("/bookings", params={"status": "pending"}, headers=owner).json()
    assert [x["id"] for x in waiting] == [b["id"]]  # the kitchen screen sees the request

    note = "Yes, we'll have a cake ready for your parents. £15, paid on the day."
    r = c.post(f"/bookings/{b['id']}/status", headers=owner, json={"status": "confirmed", "message": note})
    assert r.status_code == 200, r.text
    assert c.get("/bookings", params={"status": "pending"}, headers=owner).json() == []
    seen = c.get(f"/bookings/{b['id']}", headers=guest).json()
    assert seen["status"] == "confirmed" and seen["staff_message"] == note
    assert note in _texts(b["id"])[-1] and "Confirmed!" in _texts(b["id"])[-1]
    # Can't answer twice.
    assert c.post(f"/bookings/{b['id']}/status", headers=owner, json={"status": "declined"}).status_code == 409

    r = c.post(f"/bookings/{b['id']}/message", headers=owner, json={"message": "Candles included!"})
    assert r.status_code == 200 and r.json()["staff_message"] == "Candles included!"
    assert "Candles included!" in _texts(b["id"])[-1]
    assert c.post(f"/bookings/{b['id']}/seat", headers=owner).status_code == 201


def test_declined_request_frees_the_table_and_auto_confirm_switch(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    seven = "2026-10-02T19:00:00+01:00"
    ids = []
    for i in range(10):
        r = c.post("/bookings", json={"name": f"G{i}", "phone": "07700900111", "guests": 4, "booking_at": seven})
        ids.append(r.json()["id"])
    assert c.post("/bookings", json={"name": "X", "phone": "07700900111", "guests": 4, "booking_at": seven}).status_code == 409
    r = c.post(f"/bookings/{ids[0]}/status", headers=owner, 
                 json={"status": "declined", "message": "Kitchen closed for a private event."})
    assert r.status_code == 200 and r.json()["status"] == "declined"
    assert "can't take your booking" in _texts(ids[0])[-1] and "private event" in _texts(ids[0])[-1]
    r = c.post("/bookings", json={"name": "X", "phone": "07700900111", "guests": 4, "booking_at": seven})
    assert r.status_code == 201  # the declined request's table is free again

    assert c.patch("/admin/settings", headers=owner, json={"booking_auto_confirm": True}).status_code == 200
    r = c.post("/bookings", json={"name": "Y", "phone": "07700900111", "guests": 2, "booking_at": "2026-10-02T13:30:00+01:00"})
    assert r.status_code == 201 and r.json()["status"] == "confirmed"

    # The customer can cancel with the link from their text.
    tok = {"X-Booking-Token": r.json()["view_token"]}
    assert c.post(f"/bookings/{r.json()['id']}/cancel", headers=tok).json()["status"] == "cancelled"


def test_phone_booking_by_staff_is_confirmed_straight_away(client):
    owner = login(client, "owner@purevegi.co.uk", "owner-pass-123")
    r = client.post("/bookings", headers=owner, json={"name": "Phone guest", "phone": "07700900222", "guests": 2,
                                                       "booking_at": "2026-10-02T18:00:00+01:00"})
    assert r.status_code == 201 and r.json()["status"] == "confirmed"


def test_booking_updates_go_out_on_every_channel(client):
    """A guest's booking: web push to their browser, email, and SMS from the restaurant's phone."""
    import httpx
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from app import db
    from app.config import AppConfig
    from app.services import notify, webpush

    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    r = c.post("/bookings", json={"name": "Gurdit", "phone": "07778233556", "guests": 2, "email": "gurdit@example.com",
                                  "booking_at": "2026-10-02T18:00:00+01:00", "notes": "Cake please"})
    b = r.json()
    assert b["email"] == "gurdit@example.com"
    browser = ec.generate_private_key(ec.SECP256R1())
    keys = {"p256dh": webpush.b64u(browser.public_key().public_bytes(serialization.Encoding.X962,
                                                                     serialization.PublicFormat.UncompressedPoint)),
            "auth": webpush.b64u(b"0123456789abcdef")}
    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/xyz", "keys": keys, "booking_id": b["id"]}
    assert c.post("/push/web-subscribe", json=sub).status_code == 404  # needs the booking's token
    assert c.post("/push/web-subscribe", json={**sub, "booking_token": b["view_token"]}).status_code == 204
    c.post(f"/bookings/{b['id']}/status", headers=owner, json={"status": "confirmed", "message": "Cake is on us!"})

    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(201, json={})

    class SMTP:
        sent: typing.ClassVar[list] = []

        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def starttls(self):
            pass

        def login(self, *a):
            pass

        def send_message(self, msg):
            SMTP.sent.append(msg)

    pub, priv = webpush.new_vapid_keys()
    cfg = AppConfig(vapid_public_key=pub, vapid_private_key=priv, smtp_host="smtp.example.com", smtp_user="u", smtp_password="p",
                    sms_provider="android", smsgate_user="pv", smsgate_password="s")
    sender = notify.Sender(cfg, client=httpx.Client(transport=httpx.MockTransport(handler)), smtp_factory=SMTP)
    with db._SessionLocal() as s:
        assert notify.send_due(s, sender) == 2  # "request sent" and "confirmed"
    hosts = [r.url.host for r in calls]
    assert hosts.count("fcm.googleapis.com") == 2 and hosts.count("api.sms-gate.app") == 2
    assert len(SMTP.sent) == 2 and any("Cake is on us!" in m.get_body(("plain",)).get_content() for m in SMTP.sent)


def test_leaflet_menu_sizes_toppings_and_meal_upgrade(client):
    """Pizza price follows the size; toppings are priced for that size only; a meal needs a can."""
    c = client
    menu = c.get("/menu").json()
    assert [cat["name"] for cat in menu][:3] == ["Pizzas", "Burgers", "Wraps"]
    marg = next(i for i in menu[0]["items"] if i["name"] == "Margarita")
    opt = {(g["name"], o["name"]): o["id"] for g in marg["option_groups"] for o in g["options"]}
    groups = {g["name"]: g for g in marg["option_groups"]}
    assert groups["Extra toppings (80p each)"]["shown_if"] == '10" (6 slices)'
    ten, fourteen = opt[("Size", '10" (6 slices)')], opt[("Size", '14" (10 slices)')]
    olives10, paneer10 = opt[("Extra toppings (80p each)", "Olives")], opt[("Extra toppings (80p each)", "Paneer")]
    olives14 = opt[("Extra toppings (£1.20 each)", "Olives")]

    def order(item_id, option_ids):
        return c.post("/orders", json={"type": "collection", "customer_name": "T", "customer_phone": "07700900111",
                                       "items": [{"menu_item_id": item_id, "quantity": 1, "option_ids": option_ids}]})

    r = order(marg["id"], [ten, olives10, paneer10])
    assert r.status_code == 201, r.text
    assert r.json()["subtotal_pence"] == 650 + 80 + 80          # 10" £6.50 + two toppings at 80p
    assert order(marg["id"], [ten, olives14]).status_code == 400  # 14" topping on a 10" pizza
    assert order(marg["id"], []).status_code == 400               # size is required
    assert order(marg["id"], [fourteen]).json()["subtotal_pence"] == 999

    burger = next(i for i in menu[1]["items"] if i["name"] == "Veggie Burger")
    b = {(g["name"], o["name"]): o["id"] for g in burger["option_groups"] for o in g["options"]}
    meal, coke = b[("Make it a meal", "Fries + can of pop")], b[("Choose your can", "Coke")]
    assert order(burger["id"], [meal]).status_code == 400          # meal needs a can
    assert order(burger["id"], [coke]).status_code == 400          # can only comes with the meal
    assert order(burger["id"], [meal, coke]).json()["subtotal_pence"] == 450 + 249


def test_closed_at_night_no_orders(client):
    """2am Saturday: closed, so neither collection nor delivery orders are taken."""
    c = client
    at_time(datetime(2026, 10, 3, 1, 0, tzinfo=UTC))  # Saturday 2am London
    info = c.get("/restaurant").json()
    assert info["open_now"] is False and info["next_open"].startswith("2026-10-03T12:00")
    assert info["delivery"]["next_open"].startswith("2026-10-03T17:00")
    item = plain_item(c)
    r = c.post("/orders", json={"type": "collection", "customer_name": "T", "customer_phone": "07700900111",
                                "items": [{"menu_item_id": item, "quantity": 1}]})
    assert r.status_code == 409 and "closed" in r.json()["detail"]
    r = c.post("/orders", json={"type": "delivery", "customer_name": "T", "customer_phone": "07700900111",
                                "items": [{"menu_item_id": item, "quantity": 1}], "address": ADDRESS})
    assert r.status_code == 409 and "Next delivery: today at 5pm" in r.json()["detail"]


def test_last_delivery_order_before_ten_shows_in_kitchen(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(datetime(2026, 10, 2, 20, 55, tzinfo=UTC))  # 9:55pm Friday: still delivering
    order = c.post("/orders", json={"type": "delivery", "customer_name": "Late", "customer_phone": "07700900222",
                                    "items": [{"menu_item_id": plain_item(c), "quantity": 1}], "address": ADDRESS}).json()
    assert c.post(f"/orders/{order['id']}/test-pay", headers={"X-Order-Token": order["view_token"]}).json()["status"] == "placed"
    assert any(t["order"]["id"] == order["id"] for t in c.get("/kitchen/queue", headers=owner).json())
    at_time(datetime(2026, 10, 2, 21, 0, tzinfo=UTC))  # 10pm: delivery closed
    r = c.post("/orders", json={"type": "delivery", "customer_name": "Too late", "customer_phone": "07700900222",
                                "items": [{"menu_item_id": plain_item(c), "quantity": 1}], "address": ADDRESS})
    assert r.status_code == 409


def test_busy_meter_special_and_reviews(client):
    from app import deps
    from app.main import app

    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    assert c.get("/restaurant/busy").json()["level"] == "quiet"
    assert c.patch("/admin/settings", headers=owner, json={"busy_orders": 2, "very_busy_orders": 3}).status_code == 200
    item = plain_item(c)
    for _ in range(2):
        r = c.post("/orders", json={"type": "collection", "customer_name": "T", "customer_phone": "07700900111",
                                    "items": [{"menu_item_id": item, "quantity": 1}]}).json()
        c.post(f"/orders/{r['id']}/test-pay", headers={"X-Order-Token": r["view_token"]})
    busy = c.get("/restaurant/busy").json()
    assert busy["orders"] == 2 and busy["level"] == "busy"
    assert c.get("/restaurant").json()["busy"]["level"] == "busy"

    r = c.patch("/admin/settings", headers=owner, json={
        "special_item_id": item, "special_note": "Fresh today", "special_day": "2026-10-02",
        "reviews": [{"name": "Harpreet", "rating": 5, "text": "Best paneer wrap in Brum"}], "google_rating": 4.8})
    assert r.status_code == 200, r.text
    info = c.get("/restaurant").json()
    assert info["special"] == {"item_id": item, "note": "Fresh today"}
    assert info["reviews"][0]["name"] == "Harpreet" and info["google_rating"] == 4.8
    app.dependency_overrides[deps.now] = lambda: FROZEN + timedelta(days=1)
    assert c.get("/restaurant").json()["special"] is None  # only on its day
    assert c.patch("/admin/settings", headers=owner, json={"reviews": [{"name": "X", "rating": 9, "text": "y"}]}).status_code == 422


def test_security_basics(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    # A table bill by session number is staff-only (guests use their table's QR code)
    qr = c.get("/admin/tables", headers=owner).json()[0]["qr_url"].split("/t/")[1]
    c.post("/orders", json={"type": "dine_in", "table_token": qr, "items": [{"menu_item_id": plain_item(c), "quantity": 1}]})
    sid = c.get(f"/tables/qr/{qr}/bill").json()["table_session_id"]
    assert c.get(f"/tables/sessions/{sid}/bill").status_code == 401
    assert c.get(f"/tables/sessions/{sid}/bill", headers=owner).status_code == 200
    # Knowing someone's phone number no longer opens their order
    at_time(EVENING)
    o = c.post("/orders", json={"type": "delivery", "customer_name": "A", "customer_phone": "07700900999",
                                "items": [{"menu_item_id": plain_item(c), "quantity": 1}], "address": ADDRESS}).json()
    assert c.get(f"/orders/{o['id']}", headers={"X-Guest-Phone": "07700900999"}).status_code == 404
    # Silly tips and huge baskets are refused
    greedy = {"type": "collection", "customer_name": "A", "customer_phone": "07700900999", "tip_pence": 10_000_000,
              "items": [{"menu_item_id": plain_item(c), "quantity": 1}]}
    assert c.post("/orders", json=greedy).status_code == 422
    # Password guessing is slowed down
    codes = [c.post("/auth/login", json={"email": "owner@purevegi.co.uk", "password": "guess"}).status_code for _ in range(12)]
    assert codes[0] == 401 and codes[-1] == 429
    r = c.get("/menu")
    assert r.headers["X-Content-Type-Options"] == "nosniff" and r.headers["X-Frame-Options"] == "DENY"
    # The old sales report (takings without the second password) is gone
    assert c.get("/admin/reports/sales", headers=owner).status_code == 404


def test_security_monitor_is_developer_only(client, monkeypatch):
    from app import config

    monkeypatch.setenv("PV_DEVELOPER_EMAILS", "dev@nexaura.co.uk")
    config.get_config.cache_clear()
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    # Nobody else even learns the monitor exists: the owner gets "not found"
    assert c.get("/dev/check", headers=owner).status_code == 404
    assert c.get("/dev/monitor", headers=owner).status_code == 404
    assert c.get("/dev/monitor").status_code == 404
    assert "/dev/monitor" not in c.get("/openapi.json").text
    r = c.post("/auth/register", json={"name": "Dev", "email": "dev@nexaura.co.uk", "password": "a-long-unusual-pass-77"})
    assert r.status_code == 201, r.text
    dev = login(c, "dev@nexaura.co.uk", "a-long-unusual-pass-77")
    assert c.get("/dev/check", headers=dev).status_code == 204
    assert c.get("/admin/settings", headers=dev).status_code == 403  # the developer login has no restaurant powers
    c.post("/auth/login", json={"email": "owner@purevegi.co.uk", "password": "guess"})
    r = c.get("/dev/monitor", headers=dev)
    assert r.status_code == 200, r.text
    data = r.json()
    checks = {x["name"]: x for x in data["checks"]}
    assert len(checks) >= 25
    assert checks["Strong passwords"]["status"] == "fail"  # the test owner password is on the easy list
    assert "(owner)" in checks["Strong passwords"]["detail"]
    assert checks["Speed limiter working"]["status"] == "ok"
    assert checks["Silly amounts refused"]["status"] == "ok"
    assert checks["Database"]["status"] == "ok"
    assert checks["Wrong passwords (last hour)"]["detail"].startswith("1 ")
    assert any(e["kind"] == "login_failed" and "***@" in e["who"] for e in data["events"])
    assert sum(data["summary"].values()) == len(data["checks"])


def test_driver_sees_deliveries_only(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    r = c.post("/admin/staff", headers=owner, json={"name": "Dan", "email": "dan@purevegi.co.uk",
                                                    "password": "driver-pass-123", "role": "driver"})
    assert r.status_code == 201, r.text
    driver = login(c, "dan@purevegi.co.uk", "driver-pass-123")
    for path in ("/kitchen/queue", "/till/tables", "/till/waiting", "/admin/orders", "/admin/menu", "/bookings"):
        assert c.get(path, headers=driver).status_code == 403, path
    assert c.get("/driver/orders", headers=driver).status_code == 200
    at_time(EVENING)
    item = [{"menu_item_id": plain_item(c), "quantity": 1}]
    pickup = c.post("/orders", json={"type": "collection", "customer_name": "A", "customer_phone": "07700900111",
                                     "items": item}).json()
    drop = c.post("/orders", json={"type": "delivery", "customer_name": "B", "customer_phone": "07700900112", "items": item,
                                   "address": ADDRESS}).json()
    assert c.get(f"/orders/{pickup['id']}", headers=driver).status_code == 404
    assert c.get(f"/orders/{drop['id']}", headers=driver).status_code == 200
    assert c.post(f"/orders/{drop['id']}/cancel", headers=driver).status_code == 403
    import pytest as _pytest
    from starlette.websockets import WebSocketDisconnect

    token = driver["Authorization"].split()[1]
    with _pytest.raises(WebSocketDisconnect), c.websocket_connect(f"/ws/kitchen?token={token}") as ws:
        ws.receive_text()


def test_dish_photo_upload(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    r = c.post("/admin/photos", headers=owner, files={"file": ("pizza.png", png, "image/png")})
    assert r.status_code == 201, r.text
    url = r.json()["url"]
    got = c.get(url)
    assert got.status_code == 200 and got.content == png and got.headers["content-type"] == "image/png"
    assert "immutable" in got.headers["cache-control"]
    # A script renamed to .jpg is refused, and so is anyone without a manager login
    bad = c.post("/admin/photos", headers=owner, files={"file": ("x.jpg", b"<script>alert(1)</script>", "image/jpeg")})
    assert bad.status_code == 415
    assert c.post("/admin/photos", files={"file": ("pizza.png", png, "image/png")}).status_code == 401
    assert c.get("/photos/99999").status_code == 404


def test_till_note_per_dish_reaches_kitchen(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    r = c.post("/till/orders", headers=owner, json={"service": "takeaway", "payment_method": "card", "items": [
        {"menu_item_id": plain_item(c), "quantity": 1, "notes": "No onion, Extra spicy"}]})
    assert r.status_code == 201, r.text
    queue = c.get("/kitchen/queue", headers=owner).json()
    ticket = next(t for t in queue if t["order"]["id"] == r.json()["id"])
    assert ticket["order"]["items"][0]["notes"] == "No onion, Extra spicy"


def test_first_start_on_a_new_live_server(tmp_path, monkeypatch):
    """Render: an empty database gets the owner login, menu and tables from PV_OWNER_EMAIL / PV_OWNER_PASSWORD."""
    monkeypatch.setenv("PV_DATABASE_URL", f"sqlite:///{tmp_path}/fresh.db")
    monkeypatch.setenv("PV_JWT_SECRET", "test-secret-that-is-long-enough-for-hs256-signing")
    monkeypatch.setenv("PV_OWNER_EMAIL", "Boss@PureVegi.co.uk")
    monkeypatch.setenv("PV_OWNER_PASSWORD", "a-long-owner-pass-42")
    monkeypatch.setenv("PV_EXTRA_ORIGINS", "https://purevegi-web.onrender.com, https://purevegi-staff.onrender.com/")
    from app import config, db, main

    config.get_config.cache_clear()
    db.init_engine()
    from app.db import Base

    Base.metadata.create_all(db.get_engine())
    main._first_owner()
    main._first_owner()  # a restart changes nothing
    from fastapi.testclient import TestClient

    with TestClient(main.app) as c:
        assert login(c, "boss@purevegi.co.uk", "a-long-owner-pass-42")
        assert c.get("/menu").json()
    cfg = config.get_config()
    assert "https://purevegi-staff.onrender.com" in cfg.allowed_origins
    config.get_config.cache_clear()


def _signup(c, email, phone=None, password="Green-Samosa-42", name="Raj"):
    body = {"name": name, "email": email, "password": password}
    if phone:
        body["phone"] = phone
    return c.post("/auth/register", json=body)


def test_one_account_per_inbox_and_phone(client):
    c = client
    assert _signup(c, "Raj.Singh@gmail.com", "07700 900123").status_code == 201
    # The same inbox written differently, and the same phone written differently, are refused
    for email, phone in [("rajsingh+offers@googlemail.com", None), ("RAJ.SINGH@GMAIL.COM", None),
                         ("other@outlook.com", "+44 7700 900123"), ("other2@outlook.com", "0044-7700-900123")]:
        r = _signup(c, email, phone)
        assert r.status_code == 409, (email, phone, r.text)
    assert "phone number" in _signup(c, "other@outlook.com", "07700900123").json()["detail"]
    # Throwaway inboxes, easy passwords and silly numbers
    assert _signup(c, "x@mailinator.com").status_code == 422
    assert _signup(c, "new@outlook.com", password="Test12345").status_code == 422
    assert _signup(c, "new@outlook.com", phone="12345").status_code == 422
    # The phone is stored one way, and the account logs in with the email as typed or written differently
    assert login(c, "raj.singh@gmail.com", "Green-Samosa-42")
    assert login(c, "rajsingh@gmail.com", "Green-Samosa-42")
    me = c.get("/auth/me", headers=login(c, "raj.singh@gmail.com", "Green-Samosa-42")).json()
    assert me["phone"] == "+447700900123"


def test_password_change_and_reset_log_out_old_logins(client, monkeypatch):
    c = client
    _signup(c, "meera@outlook.com")
    old = login(c, "meera@outlook.com", "Green-Samosa-42")
    wrong = {"current_password": "wrong", "new_password": "Mango-Lassi-77"}
    assert c.post("/auth/password", headers=old, json=wrong).status_code == 403
    r = c.post("/auth/password", headers=old, json={**wrong, "current_password": "Green-Samosa-42"})
    assert r.status_code == 200
    assert c.get("/auth/me", headers=old).status_code == 401  # every older login stops working
    assert c.get("/auth/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"}).status_code == 200

    # Forgotten password: the email has a link that works once
    from app.services import notify

    sent = []
    monkeypatch.setattr(notify.Sender, "email", lambda self, to, subject, text, link=None: sent.append(link) or True)
    assert c.post("/auth/forgot", json={"email": "nobody@outlook.com"}).status_code == 204  # same answer, no email
    assert sent == []
    assert c.post("/auth/forgot", json={"email": "Meera@Outlook.com"},
                  headers={"Origin": "https://test-5173.app.github.dev"}).status_code == 204
    assert sent[0].startswith("https://test-5173.app.github.dev/reset?t=")  # back to the website they used
    token = sent[0].split("?t=")[1]
    assert c.post("/auth/reset", json={"token": token, "password": "password"}).status_code == 422
    assert c.post("/auth/reset", json={"token": token, "password": "Paneer-Tikka-55"}).status_code == 204
    assert c.post("/auth/reset", json={"token": token, "password": "Paneer-Tikka-56"}).status_code == 400  # used
    assert login(c, "meera@outlook.com", "Paneer-Tikka-55")


def test_staff_passwords_and_switching_off(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    for name, role in (("Mona", "manager"), ("Kiran", "kitchen")):
        r = c.post("/admin/staff", headers=owner, json={"name": name, "email": f"{name.lower()}@purevegi.co.uk",
                                                        "password": "Chilli-Paneer-12", "role": role})
        assert r.status_code == 201, r.text
    staff = {u["name"]: u for u in c.get("/admin/staff", headers=owner).json()}
    manager = login(c, "mona@purevegi.co.uk", "Chilli-Paneer-12")
    chef = login(c, "kiran@purevegi.co.uk", "Chilli-Paneer-12")
    # Easy passwords are refused for staff too
    assert c.post("/admin/staff", headers=owner, json={"name": "Al", "email": "al@purevegi.co.uk", "password": "Test12345",
                                                       "role": "waiter"}).status_code == 422
    # A manager can reset the chef (who is logged out straight away) but never the owner
    new = {"password": "Masala-Dosa-31"}
    assert c.post(f"/admin/staff/{staff['Kiran']['id']}/password", headers=manager, json=new).status_code == 204
    assert c.get("/kitchen/queue", headers=chef).status_code == 401
    assert c.post(f"/admin/staff/{staff['Owner']['id']}/password", headers=manager, json=new).status_code == 409
    assert c.post(f"/admin/staff/{staff['Mona']['id']}/active", headers=manager, params={"active": False}).status_code == 403
    # The owner switches the manager off: logged out straight away
    assert c.post(f"/admin/staff/{staff['Mona']['id']}/active", headers=owner, params={"active": False}).status_code == 200
    assert c.get("/admin/settings", headers=manager).status_code == 401


def test_blocking_a_customer(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    _signup(c, "trouble@outlook.com", "07700 900777", name="Trouble")
    them = login(c, "trouble@outlook.com", "Green-Samosa-42")
    found = c.get("/admin/customers", headers=owner, params={"q": "07700900777"}).json()
    assert [u["email"] for u in found] == ["trouble@outlook.com"]
    assert c.post(f"/admin/customers/{found[0]['id']}/active", headers=owner, params={"active": False}).status_code == 200
    assert c.get("/auth/me", headers=them).status_code == 401
    assert c.post("/auth/login", json={"email": "trouble@outlook.com", "password": "Green-Samosa-42"}).status_code == 403
    at_time(EVENING)
    r = c.post("/orders", json={"type": "collection", "customer_name": "T", "customer_phone": "+447700900777",
                                "items": [{"menu_item_id": plain_item(c), "quantity": 1}]})
    assert r.status_code == 403  # their number can't order as a guest either


def test_offer_once_per_customer_counts_paid_orders_only(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    r = c.post("/admin/promotions", headers=owner, json={"name": "First order", "code": "WELCOME", "kind": "percent",
                                                         "value": 10, "once_per_customer": True})
    assert r.status_code == 201, r.text
    at_time(EVENING)
    order = {"type": "collection", "customer_name": "A", "customer_phone": "07700 900555", "promo_code": "welcome",
             "items": [{"menu_item_id": plain_item(c), "quantity": 2}]}
    first = c.post("/orders", json=order).json()
    assert first["discount_pence"] > 0
    second = c.post("/orders", json=order)  # the first one isn't paid yet: still allowed
    assert second.status_code == 201
    c.post(f"/orders/{first['id']}/test-pay", headers={"X-Order-Token": first["view_token"]})
    again = c.post("/orders", json={**order, "customer_phone": "+447700900555"})
    assert again.status_code == 400 and "one per customer" in again.json()["detail"]
    promo = next(p for p in c.get("/admin/promotions", headers=owner).json() if p["code"] == "WELCOME")
    assert promo["uses"] == 1  # unpaid baskets don't use the offer up


def test_stripe_webhook_checks_the_amount_and_refunds_late_payments(client, monkeypatch):
    from app.services import payments

    c = client
    at_time(EVENING)
    o = c.post("/orders", json={"type": "collection", "customer_name": "A", "customer_phone": "07700900556",
                                "items": [{"menu_item_id": plain_item(c), "quantity": 1}]}).json()
    from app import db as dbm
    from app.models import Order

    s = next(dbm.get_db())
    s.get(Order, o["id"]).stripe_payment_intent_id = "pi_test_1"
    s.commit()
    refunds = []
    monkeypatch.setattr(payments, "parse_webhook", lambda body, sig, cfg: __import__("json").loads(body))
    monkeypatch.setattr(payments, "refund_intent", lambda intent_id, cfg, key: refunds.append(intent_id))

    def hook(amount, currency="gbp"):
        event = {"type": "payment_intent.succeeded",
                 "data": {"object": {"id": "pi_test_1", "amount_received": amount, "currency": currency, "metadata": {}}}}
        return c.post("/payments/stripe-webhook", json=event, headers={"Stripe-Signature": "t"})

    hook(1)  # 1p for a whole order: not paid
    hook(o["total_pence"], "usd")
    assert c.get(f"/orders/{o['id']}", headers={"X-Order-Token": o["view_token"]}).json()["status"] == "pending_payment"
    # The customer cancels, then the payment arrives anyway: refunded automatically
    from app.domain.order_flow import Status

    s.get(Order, o["id"]).status = Status.CANCELLED
    s.commit()
    hook(o["total_pence"])
    assert refunds == ["pi_test_1"]
    s.close()


def test_stripe_webhook_with_a_real_signature(client, monkeypatch):
    """The real check, not a stand-in: Stripe signs the message with the signing secret."""
    import hashlib
    import hmac
    import json
    import time

    from app import config

    monkeypatch.setenv("PV_STRIPE_WEBHOOK_SECRET", "whsec_test_secret")
    config.get_config.cache_clear()
    body = json.dumps({"id": "evt_1", "object": "event", "type": "payment_intent.succeeded",
                       "data": {"object": {"id": "pi_unknown", "object": "payment_intent", "amount_received": 100,
                                           "currency": "gbp", "metadata": {}}}})
    t = int(time.time())
    good = hmac.new(b"whsec_test_secret", f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
    headers = {"Content-Type": "application/json"}
    r = client.post("/payments/stripe-webhook", content=body, headers={**headers, "Stripe-Signature": f"t={t},v1={good}"})
    assert r.status_code == 200, r.text
    r = client.post("/payments/stripe-webhook", content=body, headers={**headers, "Stripe-Signature": f"t={t},v1={'0' * 64}"})
    assert r.status_code == 400  # a fake "it's paid" message is refused


def test_legal_details_allergen_check_and_deleting_an_account(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    r = c.patch("/admin/settings", headers=owner, json={"legal_name": "Pure Vegi Ltd", "company_number": "12345678",
                                                         "contact_email": "info@purevegi.store", "ico_registration": "ZB123456"})
    assert r.status_code == 200, r.text
    assert c.post("/admin/allergens/confirm").status_code == 401
    assert c.post("/admin/allergens/confirm", headers=owner).json()["allergens_checked_by"] == "Owner"
    legal = c.get("/restaurant").json()["legal"]
    assert legal["legal_name"] == "Pure Vegi Ltd" and legal["company_number"] == "12345678" and legal["allergens_checked_on"]

    # A customer deletes their account: details wiped, the order stays for the tax records
    _signup(c, "leaving@outlook.com", "07700 900888", name="Leaving Person")
    me = login(c, "leaving@outlook.com", "Green-Samosa-42")
    at_time(EVENING)
    o = c.post("/orders", headers=me, json={"type": "collection", "items": [{"menu_item_id": plain_item(c), "quantity": 1}]})
    assert o.status_code == 201, o.text
    assert c.post("/auth/delete-account", headers=me, json={"password": "wrong"}).status_code == 403
    assert c.post("/auth/delete-account", headers=me, json={"password": "Green-Samosa-42"}).status_code == 204
    assert c.get("/auth/me", headers=me).status_code == 401
    assert c.post("/auth/login", json={"email": "leaving@outlook.com", "password": "Green-Samosa-42"}).status_code == 401
    kept = next(x for x in c.get("/admin/orders", headers=owner).json() if x["id"] == o.json()["id"])
    assert kept["customer_name"] == "Deleted customer" and kept["customer_phone"] == ""
    # The same email and phone can sign up again later
    assert _signup(c, "leaving@outlook.com", "07700 900888").status_code == 201
    # Staff can't delete their login this way
    assert c.post("/auth/delete-account", headers=owner, json={"password": "owner-pass-123"}).status_code == 403


def test_end_of_day_report_and_receipts(client, monkeypatch):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    item = plain_item(c)
    sale = {"items": [{"menu_item_id": item, "quantity": 2}], "payment_method": "card"}
    card = c.post("/till/orders", headers=owner, json=sale).json()
    c.post("/till/orders", headers=owner, json={"items": [{"menu_item_id": item, "quantity": 1}], "payment_method": "cash",
                                                "service": "eat_in", "cash_given_pence": 5000})
    day = {"day": "2026-10-02"}
    assert c.post("/admin/reports/day", headers=owner, json={**day, "password": "guess"}).status_code == 403
    r = c.post("/admin/reports/day", headers=owner, json={**day, "password": "owner-pass-123"}).json()
    assert r["orders"] == 2 and r["methods"]["card"]["orders"] == 1 and r["methods"]["cash"]["orders"] == 1
    assert r["total_pence"] == r["methods"]["card"]["total_pence"] + r["methods"]["cash"]["total_pence"]
    assert {ch["name"] for ch in r["channels"]} == {"Till takeaway", "Till eat in"}
    assert r["top_dishes"][0]["quantity"] == 3

    from app.services import notify

    sent = []
    monkeypatch.setattr(notify.Sender, "email", lambda self, to, subject, text, link=None: sent.append((to, text)) or True)
    guest = {"email": "guest@outlook.com"}
    assert c.post(f"/orders/{card['id']}/receipt", json=guest).status_code == 404  # staff or the customer only
    assert c.post(f"/orders/{card['id']}/receipt", headers=owner, json={"email": "guest@outlook.com"}).status_code == 204
    to, text = sent[0]
    assert to == "guest@outlook.com" and f"Order #{card['id']}" in text and "TOTAL" in text and "Paid by card" in text


def test_phone_delivery_order_finds_customer_by_postcode(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    item = plain_item(c)
    # Raj ordered online before
    o = c.post("/orders", json={"type": "delivery", "customer_name": "Raj", "customer_phone": "07700 900321",
                                "items": [{"menu_item_id": item, "quantity": 2}],
                                "address": {**ADDRESS, "line1": "12 Rookery Rd"}}).json()
    c.post(f"/orders/{o['id']}/test-pay", headers={"X-Order-Token": o["view_token"]})
    # He rings up: the till finds him by postcode and house number, or by his number
    assert c.get("/till/customers", params={"postcode": "B21 9AA"}).status_code == 401
    rows = c.get("/till/customers", headers=owner, params={"postcode": "b219aa", "house": "12"}).json()
    assert len(rows) == 1 and rows[0]["name"] == "Raj" and rows[0]["phone"] == "+447700900321"
    assert rows[0]["address"]["line1"] == "12 Rookery Rd" and rows[0]["orders"] == 1 and rows[0]["usual"]
    assert c.get("/till/customers", headers=owner, params={"postcode": "B21 9AA", "house": "14"}).json() == []
    assert len(c.get("/till/customers", headers=owner, params={"phone": "07700900321"}).json()) == 1
    # The phone order goes to the kitchen and then to the drivers like any delivery, with the delivery fee
    sale = {"service": "delivery", "payment_method": "cash", "customer_name": "Raj", "customer_phone": "07700900321",
            "address": rows[0]["address"], "items": [{"menu_item_id": item, "quantity": 1}]}
    r = c.post("/till/orders", headers=owner, json=sale)
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["type"] == "delivery" and d["channel"] == "till" and d["paid_at"]
    assert d["total_pence"] == d["subtotal_pence"] + d["delivery_fee_pence"]
    assert c.post("/till/orders", headers=owner, json={**sale, "address": None}).status_code == 400
    far = {**rows[0]["address"], "lat": 51.5, "lng": -0.12}  # London
    assert c.post("/till/orders", headers=owner, json={**sale, "address": far}).status_code == 400


def test_one_thank_you_email_per_order_steps_live_on_the_page(client):
    """Accepted, cooking, ready, collected show live and as push; the inbox gets one "thanks for your order"."""
    import typing as _t

    from app import db
    from app.config import AppConfig
    from app.services import notify

    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    r = c.post("/auth/register", json={"name": "Asha", "email": "asha@example.com", "phone": "07700900777",
                                       "password": "customer-pass-77"})
    me = {"Authorization": f"Bearer {r.json()['access_token']}"}
    o = c.post("/orders", headers=me, json={"type": "collection", "items": [{"menu_item_id": plain_item(c), "quantity": 1}]})
    assert o.status_code == 201, o.text
    oid = o.json()["id"]
    c.post(f"/orders/{oid}/dev-pay", headers=owner)
    for step in ("accept", "start", "ready", "handed-over"):
        assert c.post(f"/kitchen/orders/{oid}/{step}", headers=owner, json={}).status_code == 200, step

    class SMTP:
        sent: _t.ClassVar[list] = []

        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def starttls(self):
            pass

        def login(self, *a):
            pass

        def send_message(self, msg):
            SMTP.sent.append(msg)

    sender = notify.Sender(AppConfig(_env_file=None, smtp_host="smtp.example.com", smtp_user="u", smtp_password="p"),
                           smtp_factory=SMTP)
    with db._SessionLocal() as s:
        assert notify.send_due(s, sender) >= 5  # every step still goes out as a notification (push, the page)
    subjects = [m["Subject"] for m in SMTP.sent]
    assert subjects.count(f"Pure Vegi: Thanks for your order #{oid}") == 1, subjects
    # No inbox message for the steps in between (a review request after the meal is fine)
    steps = {"Pure Vegi: Accepted by Pure Vegi", "Pure Vegi: Cooking now", "Pure Vegi: Ready to collect", "Pure Vegi: Enjoy!"}
    assert not steps & set(subjects), subjects


def test_phone_collection_order(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    sale = {"service": "collection", "payment_method": "cash", "items": [{"menu_item_id": plain_item(c), "quantity": 1}]}
    assert c.post("/till/orders", headers=owner, json=sale).status_code == 400  # needs a name and phone
    r = c.post("/till/orders", headers=owner, json={**sale, "customer_name": "Meena", "customer_phone": "07700 900432"})
    assert r.status_code == 201, r.text
    assert r.json()["type"] == "collection" and r.json()["customer_phone"] == "+447700900432"


def test_table_open_tab_pay_at_the_end(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    tables = c.get("/admin/tables", headers=owner).json()
    t3 = tables[2]
    qr = t3["qr_url"].split("/t/")[1]
    item = plain_item(c)
    # 1. The guest scans and chooses "pay at the end": the kitchen doesn't see it until the cashier approves
    o = c.post("/orders", json={"type": "dine_in", "table_token": qr, "pay_later": True,
                                "items": [{"menu_item_id": item, "quantity": 2}]}).json()
    assert o["status"] == "pending_payment" and o["bill_later"] and not o.get("pay_code")
    queue_ids = lambda: [t["order"]["id"] for t in c.get("/kitchen/queue", headers=owner).json()]  # noqa: E731
    assert o["id"] not in queue_ids()
    bill = c.get(f"/tables/qr/{qr}/bill").json()
    assert bill["waiting_approval"] == 1 and bill["due_pence"] == 0
    waiting = c.get("/till/approvals", headers=owner).json()
    assert [w["id"] for w in waiting] == [o["id"]] and waiting[0]["table_number"] == t3["number"]
    assert c.post(f"/till/orders/{o['id']}/approve").status_code == 401
    assert c.post(f"/till/orders/{o['id']}/approve", headers=owner).json()["status"] in ("placed", "accepted")
    assert o["id"] in queue_ids()
    bill = c.get(f"/tables/qr/{qr}/bill").json()
    assert bill["waiting_approval"] == 0 and bill["due_pence"] == o["total_pence"]

    # 2. "Two more cokes, please": the cashier adds them from the till; the guest's phone bill shows them
    more = c.post("/till/orders", headers=owner, json={"table_id": t3["id"], "pay_later": True,
                                                         "items": [{"menu_item_id": item, "quantity": 1}]})
    assert more.status_code == 201, more.text
    assert more.json()["type"] == "dine_in" and more.json()["table_number"] == t3["number"] and not more.json()["paid_at"]
    bill = c.get(f"/tables/qr/{qr}/bill").json()
    assert len(bill["orders"]) == 2 and bill["due_pence"] == o["total_pence"] + more.json()["total_pence"]

    # 3. Someone who ordered at the counter and sat at table 4 is on table 4's bill
    assert [t["number"] for t in c.get("/till/table-list", headers=owner).json()][:4] == [t["number"] for t in tables[:4]]
    t4 = tables[3]
    one = [{"menu_item_id": item, "quantity": 1}]
    c.post("/till/orders", headers=owner, json={"table_id": t4["id"], "pay_later": True, "items": one})
    tabs = {t["table_number"]: t for t in c.get("/till/tables", headers=owner).json()}
    assert tabs[t4["number"]]["due_pence"] > 0

    # 4. A prank order is declined and never cooked; an unapproved one is dropped when the table pays
    prank = c.post("/orders", json={"type": "dine_in", "table_token": qr, "pay_later": True,
                                    "items": [{"menu_item_id": item, "quantity": 9}]}).json()
    assert c.post(f"/till/orders/{prank['id']}/decline", headers=owner).json()["status"] == "cancelled"
    late = c.post("/orders", json={"type": "dine_in", "table_token": qr, "pay_later": True,
                                   "items": [{"menu_item_id": item, "quantity": 1}]}).json()
    sid = bill["table_session_id"]
    assert c.post(f"/tables/sessions/{sid}/paid", headers=owner, json={"payment_method": "card"}).status_code == 204
    track = c.get(f"/orders/{late['id']}", headers={"X-Order-Token": late["view_token"]}).json()
    assert track["status"] == "cancelled"
    assert c.post("/till/orders", headers=owner, json={"pay_later": True, "items": one}).status_code == 400


def test_move_the_setup_from_the_test_site_to_the_live_site(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    # The test site has a dish photo and its own settings
    png = b"\x89PNG\r\n\x1a\n" + b"\x01" * 40
    url = c.post("/admin/photos", headers=owner, files={"file": ("p.png", png, "image/png")}).json()["url"]
    menu = c.get("/admin/menu", headers=owner).json()
    item = menu[0]["items"][0]
    c.put(f"/admin/items/{item['id']}", headers=owner, json={**item, "image_url": url, "category_id": menu[0]["id"]})
    c.patch("/admin/settings", headers=owner, json={"legal_name": "Pure Vegi Ltd"})
    assert c.get("/admin/transfer/export").status_code == 401
    setup = c.get("/admin/transfer/export", headers=owner).json()
    assert setup["pure_vegi_setup"] == 1 and setup["photos"] and setup["settings"]["legal_name"] == "Pure Vegi Ltd"
    n_dishes = sum(len(cat["items"]) for cat in setup["categories"])

    r = c.post("/admin/transfer/import", headers=owner, json=setup)
    assert r.status_code == 200, r.text
    assert r.json()["dishes"] == n_dishes and r.json()["photos"] == 1
    moved = next(i for cat in c.get("/menu").json() for i in cat["items"] if i["name"] == item["name"])
    assert moved["image_url"].startswith("/photos/") and c.get(moved["image_url"]).content == png
    # Once a site has orders, importing is refused (it would replace a live menu)
    at_time(EVENING)
    c.post("/orders", json={"type": "collection", "customer_name": "A", "customer_phone": "07700900999",
                            "items": [{"menu_item_id": plain_item(c), "quantity": 1}]})
    assert c.post("/admin/transfer/import", headers=owner, json=setup).status_code == 409
    assert c.post("/admin/transfer/import", headers=owner, json={"x": 1}).status_code == 422


def test_login_limit_cant_be_dodged_with_email_spellings_or_a_fake_ip(client):
    """Security fix 1: 'owner+1@', ' OWNER@' and a made-up X-Forwarded-For all share one counter per account."""
    from app import ratelimit

    c = client
    ratelimit.reset_all()  # the fixture's own owner login already counted once
    spellings = [f"owner+{i}@purevegi.co.uk" for i in range(6)] + [" OWNER@purevegi.co.uk", "Owner@PureVegi.co.uk",
                                                                     "owner+x@purevegi.co.uk", "owner+y@purevegi.co.uk"]
    for i, email in enumerate(spellings):  # 10 wrong guesses, each with a different spelling and a different "IP"
        r = c.post("/auth/login", json={"email": email, "password": "wrong-guess-1"},
                   headers={"X-Forwarded-For": f"10.0.0.{i}"})
        assert r.status_code == 401, r.text
    r = c.post("/auth/login", json={"email": "owner+z@purevegi.co.uk", "password": "owner-pass-123"},
               headers={"X-Forwarded-For": "10.0.0.99"})
    assert r.status_code == 429, r.text  # locked for 15 minutes, even with the right password


def test_client_ip_uses_cloudflare_header_not_x_forwarded_for():
    from starlette.requests import Request

    from app.ratelimit import client_ip

    def req(headers):
        return Request({"type": "http", "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
                        "client": ("10.1.2.3", 1234)})

    assert client_ip(req({"True-Client-IP": "81.2.69.160", "X-Forwarded-For": "1.1.1.1, 81.2.69.160"})) == "81.2.69.160"
    assert client_ip(req({"CF-Connecting-IP": "81.2.69.161"})) == "81.2.69.161"
    assert client_ip(req({"X-Forwarded-For": "6.6.6.6"})) == "10.1.2.3"  # a visitor's own header is ignored


def test_table_paid_online_with_an_old_smaller_amount_stays_open(client, monkeypatch):
    """Security fix 2: the guest opens the pay screen, more dishes are added, then the old (smaller) payment lands."""
    import json

    from app.services import payments

    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    t = c.get("/admin/tables", headers=owner).json()[1]
    qr, item = t["qr_url"].split("/t/")[1], plain_item(c)
    first = c.post("/till/orders", headers=owner, json={"table_id": t["id"], "pay_later": True,
                                                          "items": [{"menu_item_id": item, "quantity": 1}]}).json()
    bill = c.get(f"/tables/qr/{qr}/bill").json()
    old_due, sid = bill["due_pence"], bill["table_session_id"]
    c.post("/till/orders", headers=owner, json={"table_id": t["id"], "pay_later": True,
                                                  "items": [{"menu_item_id": item, "quantity": 3}]})
    assert c.get(f"/tables/qr/{qr}/bill").json()["due_pence"] > old_due
    monkeypatch.setattr(payments, "parse_webhook", lambda body, sig, cfg: json.loads(body))

    def hook(amount):
        event = {"type": "payment_intent.succeeded", "data": {"object": {
            "id": f"pi_table_{amount}", "amount_received": amount, "currency": "gbp",
            "metadata": {"table_session_id": str(sid)}}}}
        return c.post("/payments/stripe-webhook", json=event, headers={"Stripe-Signature": "t"})

    assert hook(old_due).status_code == 200
    bill = c.get(f"/tables/qr/{qr}/bill").json()
    assert not bill["paid"] and bill["pay_at_till"], bill  # still open, and at the top of the till
    assert first["id"]
    assert hook(bill["due_pence"]).status_code == 200  # the full amount closes it
    assert c.get(f"/tables/qr/{qr}/bill").status_code == 404  # closed: nothing open at this table


def test_allergy_question_is_kept_on_the_order(client):
    """Checkout asks "food allergy?": Yes needs the details (shown to the kitchen), and both answers are recorded."""
    c = client
    at_time(EVENING)
    base = {"type": "collection", "customer_name": "A", "customer_phone": "07700900557",
            "items": [{"menu_item_id": plain_item(c), "quantity": 1}]}
    assert c.post("/orders", json={**base, "allergy": True, "allergy_details": " "}).status_code == 422
    yes = c.post("/orders", json={**base, "allergy": True, "allergy_details": "peanuts", "notes": "extra crispy"}).json()
    assert yes["notes"] == "ALLERGY: peanuts | extra crispy"
    assert any("food allergy (peanuts)" in (e.get("note") or "") for e in yes["events"]), yes["events"]
    no = c.post("/orders", json={**base, "allergy": False}).json()
    assert no["notes"] == "" and any("no food allergy" in (e.get("note") or "") for e in no["events"])


def test_menu_dec_2026_shakes_in_desserts_and_no_vegan_tandoori_paneer(client):
    menu = {cat["name"]: cat for cat in client.get("/menu").json()}
    assert "Shakes & Lassi" not in menu
    assert {"Milkshake", "Mango Lassi"} <= {i["name"] for i in menu["Desserts"]["items"]}
    pizzas = {i["name"]: i for i in menu["Pizzas"]["items"]}
    has_vegan = lambda i: any(g["name"] == "Vegan option" for g in i["option_groups"])  # noqa: E731
    assert not has_vegan(pizzas["Tandoori Paneer"]) and has_vegan(pizzas["Margarita"])


def test_menu_dec_2026_upgrade_moves_an_existing_live_menu():
    """The live site was seeded with the old menu: the one-off upgrade fixes it in place."""
    pytest.importorskip("sqlalchemy")
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from app import models, upgrades

    engine = create_engine("sqlite://")
    models.Base.metadata.create_all(engine)
    with Session(engine) as db:
        desserts, shakes, pizzas = (models.Category(name=n, sort_order=i) for i, n in
                                    enumerate(["Desserts", "Shakes & Lassi", "Pizzas"]))
        db.add_all([desserts, shakes, pizzas])
        db.flush()
        db.add_all([models.MenuItem(category_id=desserts.id, name="Cookie Dough", price_pence=399, sort_order=3),
                    models.MenuItem(category_id=shakes.id, name="Mango Lassi", price_pence=349, sort_order=1)])
        paneer = models.MenuItem(category_id=pizzas.id, name="Tandoori Paneer", price_pence=599)
        paneer.option_groups.append(models.OptionGroup(name="Vegan option", min_choices=0, max_choices=1, sort_order=1,
                                                       options=[models.Option(name="Make it vegan", price_pence=100)]))
        db.add(paneer)
        db.flush()
        upgrades._menu_dec_2026(db, None)
        db.commit()
        lassi = db.query(models.MenuItem).filter_by(name="Mango Lassi").one()
        assert lassi.category_id == desserts.id and lassi.sort_order > 3
        assert db.get(models.Category, shakes.id).is_active is False
        assert not db.query(models.MenuItem).filter_by(name="Tandoori Paneer").one().option_groups


def test_till_sale_keeps_the_allergy_answer(client):
    c = client
    owner = login(c, "owner@purevegi.co.uk", "owner-pass-123")
    at_time(EVENING)
    sale = {"items": [{"menu_item_id": plain_item(c), "quantity": 1}], "service": "takeaway", "payment_method": "cash"}
    assert c.post("/till/orders", headers=owner, json={**sale, "allergy": True}).status_code == 422
    r = c.post("/till/orders", headers=owner, json={**sale, "allergy": True, "allergy_details": "sesame"})
    assert r.status_code == 201, r.text
    assert r.json()["notes"].startswith("ALLERGY: sesame")
    assert any("food allergy (sesame)" in e["note"] for e in r.json()["events"])
