"""Every email to a hiker uses the shared branded layout (app/email_layout.py)."""

from __future__ import annotations

import re

import pytest

from app.account_emails import already_registered_email, google_account_email
from app.email_layout import button_html, page, text_footer

SITE = "https://trekly.ca"


@pytest.fixture(autouse=True)
def _site(monkeypatch):
    monkeypatch.setenv("APP_URL", SITE)


def _emails():
    return [
        already_registered_email("a@example.com", sign_in_url=f"{SITE}/login", reset_url=f"{SITE}/forgot-password"),
        google_account_email("a@example.com", sign_in_url=f"{SITE}/login",
                             set_password_url=f"{SITE}/auth/confirm?token_hash=x&type=recovery", one_time_link=True),
    ]


def test_account_emails_have_every_branded_part():
    for email in _emails():
        html, text = email.html, email.text
        assert f'<img src="{SITE}/email/trekly-mark.png"' in html
        assert "Or paste this link into your browser:" in html
        assert "If that wasn&#x27;t you, you can ignore this email" in html and "If that wasn't you" in text
        assert "mailto:treklyusersupport@gmail.com" in html and "treklyusersupport@gmail.com" in text
        assert f'href="{SITE}/privacy"' in html and f"Privacy Policy: {SITE}/privacy" in text


def test_account_emails_link_only_to_trekly_ca():
    for email in _emails():
        for href in re.findall(r'href="([^"]+)"', email.html):
            assert href.startswith(SITE) or href == "mailto:treklyusersupport@gmail.com", href
        for url in re.findall(r"https?://\S+", email.text):
            assert url.startswith(SITE), url


def test_button_writes_its_link_out():
    html = button_html("Go", f"{SITE}/a?b=1&c=2")
    assert html.count(f'href="{SITE}/a?b=1&amp;c=2"') == 2
    assert f">{SITE}/a?b=1&amp;c=2</a>" in html


def test_page_escapes_text():
    html = page(title="<t>", preheader="<p>", heading="<h>", body="", why="<w>")
    assert "<t>" not in html and "<h>" not in html and "&lt;w&gt;" in html


def test_text_footer_order():
    assert text_footer("Why.", "Extra.") == [
        "--", "Why.", "Extra.", "Questions? Email treklyusersupport@gmail.com.", f"Privacy Policy: {SITE}/privacy",
    ]
