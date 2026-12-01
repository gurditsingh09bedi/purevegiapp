import pytest

from app.domain.identity import (
    BadPhone,
    email_key,
    is_disposable,
    password_problem,
    password_stamp,
    uk_phone,
    uk_phone_or_raw,
)


@pytest.mark.parametrize("raw", ["07700 900123", "07700900123", "+44 7700 900123", "+44 (0)7700 900123", "0044-7700-900123",
                                 "447700900123", " 077009 00123 "])
def test_one_phone_many_spellings(raw):
    assert uk_phone(raw) == "+447700900123"


def test_landline_ok():
    assert uk_phone("0121 554 1234") == "+441215541234"


@pytest.mark.parametrize("raw", ["", "123", "07700 90012", "077009001234", "+1 202 555 0101", "08001234567x", "phone me"])
def test_bad_phones_refused(raw):
    with pytest.raises(BadPhone):
        uk_phone(raw)


def test_till_never_refuses():
    assert uk_phone_or_raw("07700900123") == "+447700900123"
    assert uk_phone_or_raw("ask at counter") == "ask at counter"


def test_same_inbox_counts_once():
    assert email_key("Raj.Singh+offer@GMAIL.com") == email_key("rajsingh@googlemail.com") == "rajsingh@gmail.com"
    assert email_key("Raj+x@outlook.com") == "raj@outlook.com"
    assert email_key("r.aj@outlook.com") != email_key("raj@outlook.com")  # dots only ignored by Gmail


def test_throwaway_emails():
    assert is_disposable("a@mailinator.com") and is_disposable("b@eu.mailinator.com")
    assert not is_disposable("a@gmail.com")


def test_password_rules():
    assert password_problem("short") is not None
    assert password_problem("Test12345") is not None
    assert password_problem("aaaaaaaa") is not None
    assert password_problem("gurdit2026!", email="gurdit@x.com") is not None
    assert password_problem("Green-Samosa-42") is None


def test_password_stamp_changes_with_password():
    assert password_stamp("scrypt$a$b") != password_stamp("scrypt$c$d")
    assert len(password_stamp(None)) == 16
