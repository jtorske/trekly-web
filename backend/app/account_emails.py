"""Emails about someone's own Trekly account, sent by the sign-up email
helper (app/routers/signup_email.py) when someone signs up with an address
that already has an account:

- already_registered_email: the account has a password. A "Sign in" button
  and a "Reset your password" link.
- google_account_email: the account only signs in with Google. A "Go to
  sign in" button and a "Set a password" link (a one-time reset link).

The shared layout is app/email_layout.py (same look as the Supabase auth
emails). Sent from RESEND_ACCOUNT_FROM_EMAIL (app/notify.py), not the
alerts address.
"""

from __future__ import annotations

from html import escape

from app.email_layout import INK, MUTED, OLIVE, button_html, page, text_footer
from app.notify import Email

FOOTER = (
    "You're getting this because someone tried to create a Trekly account with this address. "
    "If that wasn't you, you can ignore this email: nothing has changed."
)
EXPIRY = "This link works once and expires in an hour."


def _html(*, preheader: str, heading: str, paragraphs: list[str], button: tuple[str, str],
          after: list[str]) -> str:
    """`paragraphs` and `after` are already-escaped HTML."""
    body = "".join(
        f'<tr><td style="color:{INK};font-size:15px;line-height:1.55;padding:0 0 14px">{p}</td></tr>\n'
        for p in paragraphs
    )
    body += button_html(*button)
    body += "".join(
        f'\n<tr><td style="padding:14px 0 0;color:{INK};font-size:15px;line-height:1.55">{line}</td></tr>'
        for line in after
    )
    return page(title=heading, preheader=preheader, heading=heading, body=body, why=FOOTER)


def _text(paragraphs: list[str]) -> str:
    return "\n\n".join(paragraphs + text_footer(FOOTER)) + "\n"


INTRO = (
    "Someone (hopefully you) just tried to create a Trekly account with this email address, "
    "but you already have one."
)


def already_registered_email(to: str, *, sign_in_url: str, reset_url: str) -> Email:
    heading = "You already have a Trekly account"
    text = _text([
        INTRO,
        f"Sign in: {sign_in_url}",
        f"Forgotten your password? Reset your password: {reset_url}",
    ])
    html = _html(
        preheader="Sign in instead, or reset your password if you've forgotten it.",
        heading=heading,
        paragraphs=[f"{INTRO} Sign in to pick up where you left off."],
        button=("Sign in", sign_in_url),
        after=[
            f'Forgotten your password? <a href="{escape(reset_url)}" style="color:{OLIVE}">'
            "Reset your password</a>"
        ],
    )
    return Email(to=to, subject=heading, text=text, html=html)


def google_account_email(to: str, *, sign_in_url: str, set_password_url: str, one_time_link: bool) -> Email:
    """`set_password_url` is a one-time reset link when `one_time_link`, else
    the "Forgot password" page (no service-role key to make a link with)."""
    heading = "You signed up with Google"
    expiry = f" {EXPIRY}" if one_time_link else ""
    text = _text([
        INTRO,
        "You signed up with Google. Use 'Continue with Google' to sign in:",
        f"  {sign_in_url}",
        f"Prefer email and password? Set a password: {set_password_url}{expiry}",
    ])
    after = (
        f'Prefer email and password? <a href="{escape(set_password_url)}" style="color:{OLIVE}">'
        "Set a password</a>"
    )
    if one_time_link:
        after += f'<br><span style="color:{MUTED};font-size:13px">{EXPIRY}</span>'
    html = _html(
        preheader="Use 'Continue with Google' to sign in.",
        heading=heading,
        paragraphs=[INTRO, "You signed up with Google. Use <strong>Continue with Google</strong> to sign in."],
        button=("Go to sign in", sign_in_url),
        after=[after],
    )
    return Email(to=to, subject="Sign in to Trekly with Google", text=text, html=html)
