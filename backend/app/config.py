from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class AppConfig(BaseSettings):
    """Server configuration from environment variables (see .env.example)."""

    model_config = SettingsConfigDict(env_file=".env", env_prefix="PV_", extra="ignore")

    env: str = "dev"
    database_url: str = "postgresql+psycopg://purevegi:purevegi@localhost:5432/purevegi"
    jwt_secret: str = "change-me"
    jwt_minutes: int = 60 * 24 * 7
    cors_origins: list[str] = ["http://localhost:3000", "http://localhost:5173"]

    stripe_secret_key: str | None = None
    stripe_webhook_secret: str | None = None
    # Push notifications to the Pure Vegi app (Expo push service). Optional access token
    # if "enhanced security for push" is switched on in the Expo account.
    expo_access_token: str | None = None
    # SMS for guests without the app (Twilio). All three are needed to send texts.
    twilio_account_sid: str | None = None
    twilio_auth_token: str | None = None
    twilio_from_number: str | None = None

    # SMS: "android" = the restaurant's own Android phone with the free SMS Gate app
    # (https://sms-gate.app), "twilio" = Twilio. Empty = texts are only logged.
    sms_provider: str = ""
    smsgate_url: str = "https://api.sms-gate.app/3rdparty/v1"
    smsgate_user: str | None = None
    smsgate_password: str | None = None

    # Email, through any mailbox's SMTP (e.g. Gmail with an app password, or the domain's email).
    smtp_host: str | None = None
    smtp_port: int = 587  # 465 = SSL, 587 = STARTTLS
    smtp_user: str | None = None
    smtp_password: str | None = None
    smtp_from: str | None = None  # e.g. "Pure Vegi <bookings@purevegi.co.uk>"; defaults to smtp_user

    # Browser notifications (Web Push). Make a pair with: python -m app.vapid
    vapid_public_key: str | None = None
    vapid_private_key: str | None = None
    vapid_subject: str = "mailto:hello@purevegi.co.uk"

    # The customer website's address, for links in texts (e.g. https://purevegi.co.uk). Optional.
    site_url: str = ""

    # The developer's login email(s), comma separated. Only these accounts can open the hidden
    # Security monitor; nobody else (not even the owner) sees that it exists.
    developer_emails: str = ""

    # First start on a new server: make the owner login (then remove these two from the host's settings).
    owner_email: str = ""
    owner_password: str = ""
    # Send notifications from inside the API process (saves running a separate worker on small hosting).
    worker_in_api: bool = False
    # Extra allowed website addresses, comma separated (e.g. the Render addresses next to the real domain).
    extra_origins: str = ""

    # Lets staff mark test orders as paid without Stripe. Never on in production.
    dev_payments: bool = True

    @property
    def allowed_origins(self) -> list[str]:
        extra = [o.strip().rstrip("/") for o in self.extra_origins.split(",") if o.strip()]
        return [*self.cors_origins, *extra]

    @property
    def developers(self) -> set[str]:
        return {e.strip().lower() for e in self.developer_emails.split(",") if e.strip()}

    @property
    def is_prod(self) -> bool:
        return self.env == "prod"


@lru_cache
def get_config() -> AppConfig:
    cfg = AppConfig()
    if cfg.is_prod:
        # Refuse to start a live server with test settings.
        if cfg.jwt_secret == "change-me" or len(cfg.jwt_secret) < 32:
            raise RuntimeError("set PV_JWT_SECRET to a long random string (32+ characters) in production")
        if cfg.owner_password and len(cfg.owner_password) < 10:
            raise RuntimeError("PV_OWNER_PASSWORD must be at least 10 characters")
        if cfg.dev_payments:
            raise RuntimeError("set PV_DEV_PAYMENTS=false in production")
        if any("localhost" in o or "127.0.0.1" in o or o == "*" for o in cfg.allowed_origins):
            raise RuntimeError("set PV_CORS_ORIGINS to the real website addresses in production")
    return cfg
