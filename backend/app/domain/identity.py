"""Who is who: UK phone numbers, email duplicates and passwords that are too easy.

Pure functions (no database), so they are easy to test.
"""

from __future__ import annotations

import hashlib
import re


class BadPhone(ValueError):
    pass


def uk_phone(raw: str) -> str:
    """'07700 900123', '+44 7700 900123', '0044-7700-900123' -> '+447700900123'.

    One person, one format: that is what makes "one account per phone number" work. Landlines are fine too.
    """
    digits = re.sub(r"[\s\-().]", "", raw or "")
    if digits.startswith("+"):
        digits = digits[1:]
    elif digits.startswith("00"):
        digits = digits[2:]
    if not digits.isdigit():
        raise BadPhone("please enter a phone number using numbers only")
    if digits.startswith("44"):
        national = digits[2:]
        national = national[1:] if national.startswith("0") else national  # "+44 (0)7700..."
    elif digits.startswith("0"):
        national = digits[1:]
    else:
        raise BadPhone("please enter a UK phone number, e.g. 07700 900123")
    ok = len(national) == 10 if national[:1] in ("7", "3") else (national[:1] in ("1", "2") and len(national) in (9, 10))
    if not ok:
        raise BadPhone("that doesn't look like a UK phone number, e.g. 07700 900123")
    return "+44" + national


def uk_phone_or_raw(raw: str) -> str:
    """For places that must never refuse (the till): tidy the number when we can, keep it otherwise."""
    try:
        return uk_phone(raw)
    except BadPhone:
        return (raw or "").strip()


_GMAIL = {"gmail.com", "googlemail.com"}
# Throwaway inboxes people use to make extra accounts for offers.
DISPOSABLE = {
    "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "10minutemail.net",
    "tempmail.com", "temp-mail.org", "tempmailo.com", "yopmail.com", "yopmail.net", "trashmail.com", "getnada.com",
    "nada.email", "dispostable.com", "maildrop.cc", "mintemail.com", "throwawaymail.com", "fakeinbox.com", "emailondeck.com",
    "mohmal.com", "mailnesia.com", "moakt.com", "tempail.com", "burnermail.io", "spamgourmet.com", "mailcatch.com",
    "inboxkitten.com", "trashmail.de", "tmpmail.org", "tmpmail.net", "1secmail.com", "1secmail.org", "linshiyouxiang.net",
}


def email_key(email: str) -> str:
    """The same inbox written differently counts as one: case, '+anything' tags, and Gmail's ignored dots.
    'Raj.Singh+offer@GMAIL.com' and 'rajsingh@googlemail.com' -> 'rajsingh@gmail.com'."""
    local, _, domain = (email or "").strip().lower().partition("@")
    local = local.split("+", 1)[0]
    if domain in _GMAIL:
        local, domain = local.replace(".", ""), "gmail.com"
    return f"{local}@{domain}"


def is_disposable(email: str) -> bool:
    domain = (email or "").strip().lower().rpartition("@")[2]
    return domain in DISPOSABLE or any(domain.endswith("." + d) for d in DISPOSABLE)


# Passwords that are always tried first. Staff and customers can't choose these.
EASY_PASSWORDS = {
    "test12345", "password", "password1", "password12", "password123", "12345678", "123456789", "1234567890", "qwerty123",
    "qwertyuiop", "purevegi", "purevegi1", "purevegi123", "admin123", "letmein", "letmein1", "welcome1", "iloveyou",
    "11111111", "00000000", "abc12345", "abcd1234", "birmingham", "handsworth", "football", "monkey123", "sunshine",
    "owner-pass-123", "changeme", "changeme1",
}


def password_problem(password: str, email: str = "", name: str = "") -> str | None:
    """Why a new password isn't good enough, or None when it's fine."""
    p = password or ""
    if len(p) < 8:
        return "please use at least 8 characters"
    low = p.lower()
    if low in EASY_PASSWORDS or len(set(low)) < 4:
        return "that password is too easy to guess, please choose another"
    local = (email or "").split("@")[0].lower()
    if (local and len(local) >= 4 and local in low) or (name and len(name) >= 4 and name.lower().replace(" ", "") in low):
        return "please don't use your name or email in the password"
    return None


def password_stamp(password_hash: str | None) -> str:
    """A short fingerprint of the stored password, put inside login tokens: changing the password (or a reset)
    makes every older login token stop working."""
    return hashlib.sha256((password_hash or "").encode()).hexdigest()[:16]
