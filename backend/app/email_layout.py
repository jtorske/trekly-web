"""The one branded layout for every email Trekly sends to a hiker.

Same look as the Supabase auth emails (supabase/templates/build.mjs): the
logo and wordmark linked to the site, a heading, a white card, the rust
button with the link written out under it, a "why you got this" line and a
footer with the support address and the Privacy Policy. Inline styles only;
the only thing loaded from a server is the logo, from our own site.

Every email also has a plain-text version (`text_footer`). All site links
come from APP_URL (https://trekly.ca on Render).
"""

from __future__ import annotations

import os
from html import escape

INK = "#283618"
MUTED = "#5b6450"
CREAM = "#fefae0"
OLIVE = "#606c38"
BUTTON = "#a25d20"  # the site's rust fill; white text on it passes 4.5:1
BORDER = "#e3e0c8"
SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
SERIF = "Georgia,'Times New Roman',serif"
SUPPORT = "treklyusersupport@gmail.com"  # as in supabase/templates/build.mjs


def app_url() -> str:
    return os.getenv("APP_URL", "http://localhost:3000").rstrip("/")


def privacy_url() -> str:
    return f"{app_url()}/privacy"


def button_html(label: str, url: str) -> str:
    """The rust button, then the same link written out for clients that hide
    buttons or for copying."""
    href = escape(url)
    return (
        f'<tr><td style="padding:4px 0 14px">'
        f'<a href="{href}" style="display:inline-block;background:{BUTTON};color:#ffffff;font-weight:600;'
        f'font-size:15px;text-decoration:none;padding:12px 22px;border-radius:999px">{escape(label)}</a>'
        f"</td></tr>\n"
        f'<tr><td style="color:{MUTED};font-size:13px;line-height:1.5;padding:0 0 4px">'
        f"Or paste this link into your browser:</td></tr>\n"
        f'<tr><td style="font-size:13px;line-height:1.5;word-break:break-all;padding:0 0 4px">'
        f'<a href="{href}" style="color:{OLIVE}">{href}</a></td></tr>'
    )


def page(*, title: str, preheader: str, heading: str, body: str, why: str,
         extra_footer: str = "") -> str:
    """The full HTML email. `body` is the card's rows (already-escaped HTML,
    as <tr>s), `why` is plain text, `extra_footer` already-escaped HTML."""
    site = escape(app_url())
    extra = f"{extra_footer}<br>\n" if extra_footer else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>{escape(title)}</title>
</head>
<body style="margin:0;padding:0;background:{CREAM};font-family:{SANS};color:{INK}">
<div style="display:none;max-height:0;overflow:hidden">{escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{CREAM}">
<tr><td align="center" style="padding:28px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
<tr><td style="padding:0 0 18px">
<a href="{site}" style="text-decoration:none;color:{INK}">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="padding:0 10px 0 0;vertical-align:middle"><img src="{site}/email/trekly-mark.png" width="32" height="32" alt="Trekly logo" style="display:block;border:0;border-radius:7px"></td>
<td style="vertical-align:middle;font-family:{SERIF};font-size:22px;font-weight:700;color:{INK}">Trekly</td>
</tr></table>
</a>
</td></tr>
<tr><td style="background:#ffffff;border:1px solid {BORDER};border-radius:16px;padding:26px 24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="font-family:{SERIF};font-size:24px;line-height:1.25;font-weight:600;color:{INK};padding:0 0 12px">{escape(heading)}</td></tr>
{body}
</table>
</td></tr>
<tr><td style="padding:18px 8px 0;color:{MUTED};font-size:12px;line-height:1.5">
{escape(why)}<br>
{extra}Questions? Email <a href="mailto:{SUPPORT}" style="color:{OLIVE}">{SUPPORT}</a>.<br>
<a href="{escape(privacy_url())}" style="color:{OLIVE}">Privacy Policy</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
"""


def text_footer(why: str, *extra: str) -> list[str]:
    """The plain-text footer, as paragraphs."""
    return ["--", why, *extra, f"Questions? Email {SUPPORT}.", f"Privacy Policy: {privacy_url()}"]
