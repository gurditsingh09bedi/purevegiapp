"""Pure Vegi go-live simulation: runs every customer, staff and security flow end to end and prints a report.

Run from the backend folder:   python simulate.py
Each flow uses a fresh throw-away database, test payments and a frozen clock, so nothing real is touched.
"""

import sys
import time

import pytest

# (test name, section, what the flow proves)
FLOWS = [
    # --- Online customers -------------------------------------------------------------------------
    ("test_delivery_asap_to_review_prompt", "1. Online orders",
     "Register -> delivery order -> pay -> kitchen accepts/delays/cooks -> driver -> delivered -> review prompt"),
    ("test_guest_orders_pays_in_test_mode_and_tracks_with_token", "1. Online orders",
     "Guest checkout without an account, tracked only with its private token"),
    ("test_beyond_two_miles_costs_two_pounds", "1. Online orders", "Delivery fee: free nearby, £2 beyond 2 miles"),
    ("test_busy_night_adds_time_for_new_and_waiting_customers", "1. Online orders",
     "Busy night: kitchen adds time, waiting customers are told"),
    ("test_closed_at_night_no_orders", "1. Online orders", "Closed hours: no orders accepted"),
    ("test_last_delivery_order_before_ten_shows_in_kitchen", "1. Online orders",
     "Last order before 10pm still reaches the kitchen"),
    ("test_sauces_up_to_two_on_wraps", "1. Online orders", "Menu choices: max 2 sauces on wraps"),
    ("test_leaflet_menu_sizes_toppings_and_meal_upgrade", "1. Online orders", "Sizes, toppings and meal upgrades priced right"),
    ("test_offer_once_per_customer_counts_paid_orders_only", "1. Online orders", "Offers: once per customer, paid orders only"),
    ("test_one_thank_you_email_per_order_steps_live_on_the_page", "1. Online orders",
     "One 'thanks for your order' email; every other step live on the page and by push"),
    ("test_busy_meter_special_and_reviews", "1. Online orders", "Busy meter, today's special and reviews"),
    # --- Payments ---------------------------------------------------------------------------------
    ("test_stripe_webhook_checks_the_amount_and_refunds_late_payments", "2. Payments (Stripe)",
     "Webhook: signature, amount and currency checked; late payments refunded"),
    ("test_stripe_webhook_with_a_real_signature", "2. Payments (Stripe)",
     "Real Stripe signature accepted, fake one refused"),
    # --- Till -------------------------------------------------------------------------------------
    ("test_till_sale_card_or_cash_goes_to_kitchen", "3. Till (counter)", "Counter sale by card or cash goes to the kitchen"),
    ("test_till_note_per_dish_reaches_kitchen", "3. Till (counter)", "Per-dish notes reach the kitchen"),
    ("test_phone_delivery_order_finds_customer_by_postcode", "3. Till (counter)",
     "Phone delivery: postcode + house number finds the customer"),
    ("test_phone_collection_order", "3. Till (counter)", "Phone collection order"),
    ("test_end_of_day_report_and_receipts", "3. Till (counter)", "End-of-day report (password) and receipts"),
    # --- Tables -----------------------------------------------------------------------------------
    ("test_table_qr_lookup", "4. Tables (QR)", "Scan table QR -> right table"),
    ("test_table_order_is_paid_first_online_or_at_the_till", "4. Tables (QR)", "Pay first: online or with a pay code at the till"),
    ("test_table_open_tab_pay_at_the_end", "4. Tables (QR)",
     "Pay at the end: cashier approval, till adds drinks to the guest's bill, close the table"),
    ("test_tables_edit_and_delete", "4. Tables (QR)", "Add, edit and remove tables"),
    # --- Bookings ---------------------------------------------------------------------------------
    ("test_table_bookings_never_clash", "5. Bookings", "Two bookings never get the same table"),
    ("test_booking_request_waits_for_staff_then_customer_is_told", "5. Bookings", "Request -> staff confirm -> customer told"),
    ("test_declined_request_frees_the_table_and_auto_confirm_switch", "5. Bookings", "Decline frees the table; auto-confirm"),
    ("test_phone_booking_by_staff_is_confirmed_straight_away", "5. Bookings", "Phone booking by staff"),
    ("test_booking_updates_go_out_on_every_channel", "5. Bookings", "Updates by email / push / SMS"),
    # --- Accounts ---------------------------------------------------------------------------------
    ("test_one_account_per_inbox_and_phone", "6. Accounts", "One account per email AND per phone number"),
    ("test_password_change_and_reset_log_out_old_logins", "6. Accounts", "Password change/reset logs out every device"),
    ("test_blocking_a_customer", "6. Accounts", "Blocked customer can't order"),
    ("test_legal_details_allergen_check_and_deleting_an_account", "6. Accounts",
     "Legal details, allergen tick, customer deletes own account (UK GDPR)"),
    # --- Staff ------------------------------------------------------------------------------------
    ("test_staff_passwords_and_switching_off", "7. Staff", "Staff logins, password rules, switching staff off"),
    ("test_driver_sees_deliveries_only", "7. Staff", "Drivers only see deliveries"),
    ("test_dish_photo_upload", "7. Staff", "Menu photo upload (images only)"),
    # --- Security ---------------------------------------------------------------------------------
    ("test_security_basics", "8. Security",
     "Staff-only bills, no phone-number snooping, silly amounts refused, login rate limit, headers, no unlocked takings"),
    ("test_security_monitor_is_developer_only", "8. Security", "Security monitor hidden: developer login only"),
    # --- Going live -------------------------------------------------------------------------------
    ("test_first_start_on_a_new_live_server", "9. Going live", "First start on an empty live database"),
    ("test_move_the_setup_from_the_test_site_to_the_live_site", "9. Going live",
     "Move menu/settings from the test site to the live site (owner only, refused once real orders exist)"),
]


class Collector:
    def __init__(self):
        self.results = {}

    def pytest_runtest_logreport(self, report):
        name = report.nodeid.split("::")[-1]
        if report.when == "call" or report.outcome != "passed":
            if name not in self.results or report.outcome != "passed":
                msg = ""
                if report.outcome == "failed":
                    msg = str(report.longrepr).strip().splitlines()[-1][:160]
                elif report.outcome == "skipped":
                    msg = str(report.longrepr[-1]) if isinstance(report.longrepr, tuple) else "skipped"
                self.results[name] = (report.outcome, msg)


def main():
    try:
        import fastapi  # noqa: F401
        import httpx  # noqa: F401
    except ImportError:
        print("Install the backend first:  pip install -r requirements.txt   (then run python simulate.py again)")
        return 2
    col = Collector()
    started = time.time()
    pytest.main(["-q", "-p", "no:cacheprovider", "--no-header", "-o", "console_output_style=classic", "tests"], plugins=[col])
    took = time.time() - started

    print("\n" + "=" * 78)
    print(" PURE VEGI - END-TO-END SIMULATION")
    print("=" * 78)
    section, bad = None, 0
    for name, sec, what in FLOWS:
        if sec != section:
            section = sec
            print(f"\n{sec}")
        outcome, msg = col.results.get(name, ("missing", "flow not found"))
        mark = {"passed": "PASS", "failed": "FAIL", "skipped": "SKIP"}.get(outcome, "MISS")
        print(f"  [{mark}] {what}")
        if outcome != "passed":
            bad += 1
            print(f"         -> {msg}")
    other = {k: v for k, v in col.results.items() if k not in {f[0] for f in FLOWS}}
    other_ok = sum(1 for v in other.values() if v[0] == "passed")
    print(f"\nBuilding blocks (prices, times, phones, emails, push): {other_ok}/{len(other)} checks passed")
    for k, v in other.items():
        if v[0] != "passed":
            print(f"  [FAIL] {k} -> {v[1]}")
    flows_bad = bad
    bad += len(other) - other_ok
    print("=" * 78)
    print(f" {'READY' if bad == 0 else 'NOT READY'}: {len(FLOWS) - flows_bad}/{len(FLOWS)} flows ok, "
          f"{other_ok}/{len(other)} building blocks ok, {took:.0f}s")
    print("=" * 78)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
