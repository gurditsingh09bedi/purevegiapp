"""Stripe payments. Card details never reach our server: the app confirms the
PaymentIntent with Stripe, and Stripe's webhook tells us it succeeded."""

from __future__ import annotations

import json

import stripe

from ..config import AppConfig
from ..models import Order


class PaymentsNotConfigured(Exception):
    pass


def create_intent(order: Order, cfg: AppConfig) -> dict:
    if not cfg.stripe_secret_key:
        if cfg.dev_payments:
            return {"client_secret": None, "dev_mode": True, "amount_pence": order.total_pence}
        raise PaymentsNotConfigured("Stripe is not set up")
    if order.stripe_payment_intent_id:
        intent = stripe.PaymentIntent.retrieve(order.stripe_payment_intent_id, api_key=cfg.stripe_secret_key)
    else:
        intent = stripe.PaymentIntent.create(
            amount=order.total_pence,
            currency="gbp",
            automatic_payment_methods={"enabled": True},  # cards, Apple Pay, Google Pay
            metadata={"order_id": str(order.id)},
            api_key=cfg.stripe_secret_key,
            idempotency_key=f"order-{order.id}",
        )
        order.stripe_payment_intent_id = intent.id
    return {"client_secret": intent.client_secret, "dev_mode": False, "amount_pence": order.total_pence}


def create_table_intent(session, amount_pence: int, cfg: AppConfig) -> dict:
    """A payment for a whole table bill (dine-in, paid from the phone)."""
    if not cfg.stripe_secret_key:
        if cfg.dev_payments:
            return {"client_secret": None, "dev_mode": True, "amount_pence": amount_pence}
        raise PaymentsNotConfigured("Stripe is not set up")
    intent = stripe.PaymentIntent.create(
        amount=amount_pence,
        currency="gbp",
        automatic_payment_methods={"enabled": True},
        metadata={"table_session_id": str(session.id)},
        api_key=cfg.stripe_secret_key,
        idempotency_key=f"table-{session.id}-{amount_pence}",
    )
    session.stripe_payment_intent_id = intent.id
    return {"client_secret": intent.client_secret, "dev_mode": False, "amount_pence": amount_pence}


def parse_webhook(payload: bytes, signature: str, cfg: AppConfig):
    if not cfg.stripe_webhook_secret:
        raise PaymentsNotConfigured("webhook secret missing")
    # Check Stripe's signature (a fake "it's paid" message fails here), then read the event as plain JSON.
    # Plain JSON, not Stripe's event object: newer Stripe libraries' objects have no .get(), which crashed (500).
    # .strip(): a space or new line copied along with the secret would make every check fail.
    stripe.WebhookSignature.verify_header(payload.decode("utf-8"), signature, cfg.stripe_webhook_secret.strip(),
                                          stripe.Webhook.DEFAULT_TOLERANCE)
    return json.loads(payload)


def refund_intent(intent_id: str, cfg: AppConfig, key: str) -> str | None:
    """Give a whole payment back (e.g. it arrived after the order was cancelled)."""
    if not cfg.stripe_secret_key:
        return None
    return stripe.Refund.create(payment_intent=intent_id, api_key=cfg.stripe_secret_key, idempotency_key=f"refund-{key}").id


def refund(order: Order, cfg: AppConfig) -> str | None:
    """Full refund for a paid order. Returns the Stripe refund id (None in dev mode)."""
    if not order.paid_at or not order.stripe_payment_intent_id or not cfg.stripe_secret_key:
        return None
    r = stripe.Refund.create(
        payment_intent=order.stripe_payment_intent_id,
        api_key=cfg.stripe_secret_key,
        idempotency_key=f"refund-{order.id}",
    )
    return r.id
