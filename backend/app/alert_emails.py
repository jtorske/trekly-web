"""The campground alert emails: "We're watching" (alert set), "A site opened
up" (the whole stay is available) and "Your alert has ended" (the dates
passed without an opening).

Each has a plain-text and an HTML version in the shared layout
(app/email_layout.py): inline styles, no web fonts or tracking; the only
thing loaded is the logo from our own site. Every email ends with a link to
manage alerts, the support address and the Privacy Policy.
"""

from __future__ import annotations

from datetime import timedelta
from html import escape
from urllib.parse import urlencode

from app.backcountry.availability import RESULTS_URL, group_of
from app.models.availability import AvailabilityAlert
from app.email_layout import CREAM, INK, MUTED, OLIVE, app_url, button_html, page, text_footer
from app.notify import Email

# How often the poller looks (.github/workflows/alert-poller.yml).
CHECK_EVERY = "about every 30 minutes"



def booking_url_for(alert: AvailabilityAlert) -> str | None:
    """Parks Canada's booking form for the campground's park and booking type,
    opened on the alert's dates (startDate/endDate fill in the arrival and
    nights; no parameter sets party size)."""
    group = group_of(alert.site)
    if group is None:
        return None
    return RESULTS_URL + "?" + urlencode({
        "resourceLocationId": group.location_id,
        "mapId": group.map_id,
        "bookingCategoryId": group.booking_category_id,
        "startDate": alert.start_date.isoformat(),
        "endDate": (alert.start_date + timedelta(days=alert.nights)).isoformat(),
    })


def manage_url() -> str:
    return f"{app_url()}/alerts"


def _day(value) -> str:
    return f"{value:%a %b} {value.day}"


def _place(alert: AvailabilityAlert) -> str:
    site = alert.site
    return site.name + (f" ({site.site_code})" if site.site_code and site.site_code != site.name else "")


def _stay(alert: AvailabilityAlert) -> str:
    leave = alert.start_date + timedelta(days=alert.nights)
    nights = f"{alert.nights} night{'s' if alert.nights != 1 else ''}"
    return f"{_day(alert.start_date)} to {_day(leave)} ({nights}), party of {alert.party_size}"


def _trail_url(alert: AvailabilityAlert) -> str | None:
    if not alert.trail_id:
        return None
    if not alert.trail or not alert.trail.slug:
        return None
    return f"{app_url()}/trails/{alert.trail.slug}?" + urlencode({
        "start": alert.start_date.isoformat(),
        "nights": alert.nights, "party": alert.party_size,
    })


def _text(paragraphs: list[str], footer: str) -> str:
    return "\n\n".join(paragraphs + text_footer(footer, f"Manage or cancel your alerts: {manage_url()}")) + "\n"


def _html(*, preheader: str, heading: str, alert: AvailabilityAlert, intro: str,
          button: tuple[str, str] | None, after: list[str], footer: str) -> str:
    """The shared layout (app/email_layout.py) with the stay as a card."""
    park = alert.site.park.name if alert.site.park else None
    card_meta = " · ".join(escape(part) for part in (park, alert.trail.name if alert.trail else None) if part)
    after_html = "".join(
        f'\n<tr><td style="padding:10px 0 0;color:{INK};font-size:15px;line-height:1.55">{line}</td></tr>'
        for line in after
    )
    body = f"""<tr><td style="color:{INK};font-size:15px;line-height:1.55;padding:0 0 16px">{intro}</td></tr>
<tr><td style="padding:0 0 18px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{CREAM};border-radius:12px">
<tr><td style="padding:14px 16px">
<div style="font-size:16px;font-weight:600;color:{INK}">{escape(_place(alert))}</div>
{f'<div style="font-size:13px;color:{MUTED};padding-top:2px">{card_meta}</div>' if card_meta else ""}
<div style="font-size:15px;color:{INK};padding-top:8px">{escape(_stay(alert))}</div>
</td></tr>
</table>
</td></tr>
{button_html(*button) if button else ""}{after_html}"""
    manage = f'<a href="{escape(manage_url())}" style="color:{OLIVE}">Manage or cancel your alerts</a>'
    return page(title=heading, preheader=preheader, heading=heading, body=body, why=footer,
                extra_footer=manage)


FOOTER = (
    "You're getting this because a campground alert was set on Trekly with this address. "
    "If that wasn't you, you can ignore this email or cancel the alert below."
)


def watching_email(alert: AvailabilityAlert) -> Email:
    place = _place(alert)
    subject = f"We're watching {alert.site.name} for {_day(alert.start_date)}"
    text = _text([
        f"We're watching {place} for you.",
        f"  {_stay(alert)}",
        f"We check Parks Canada {CHECK_EVERY} and email you once, as soon as every night "
        "of your stay is available. Trekly doesn't book for you, so act quickly when it arrives.",
    ], FOOTER)
    html = _html(
        preheader="We'll email you as soon as every night opens up.",
        heading="We're watching",
        alert=alert,
        intro=f"We check Parks Canada {CHECK_EVERY} and email you once, as soon as every night of "
              "this stay is available.",
        button=None,
        after=["Trekly doesn't book for you, so act quickly when that email arrives."],
        footer=FOOTER,
    )
    return Email(to=alert.email, subject=subject, text=text, html=html)


def opened_email(alert: AvailabilityAlert) -> Email:
    booking_url = booking_url_for(alert) or "https://reservation.pc.gc.ca"
    trail_url = _trail_url(alert)
    subject = f"A site opened up: {alert.site.name}, {_day(alert.start_date)}"
    paragraphs = [
        f"Good news: {_place(alert)} is showing as available for your whole stay.",
        f"  {_stay(alert)}",
        "Spots go quickly and Trekly doesn't book for you, so book on Parks Canada soon:",
        f"  {booking_url}",
    ]
    if trail_url:
        paragraphs.append(f"Trail page: {trail_url}")
    paragraphs.append(
        "This alert won't email you again. If the spot is gone by the time you look, "
        "turn the alert back on from your alerts."
    )
    after = []
    if trail_url:
        after.append(f'<a href="{escape(trail_url)}" style="color:{OLIVE}">See it on the trail page</a>')
    after.append(
        f'<span style="color:{MUTED};font-size:14px">This alert won\'t email you again. If the spot is gone '
        "by the time you look, turn the alert back on from your alerts.</span>"
    )
    html = _html(
        preheader="Every night of your stay is available right now. Book on Parks Canada soon.",
        heading="A site opened up",
        alert=alert,
        intro="Every night of your stay is showing as available right now. Spots go quickly and "
              "Trekly doesn't book for you, so book on Parks Canada soon.",
        button=("Book on Parks Canada", booking_url),
        after=after,
        footer=FOOTER,
    )
    return Email(to=alert.email, subject=subject, text=_text(paragraphs, FOOTER), html=html)


def ended_email(alert: AvailabilityAlert) -> Email:
    subject = f"Your alert has ended: {alert.site.name}, {_day(alert.start_date)}"
    explore = f"{app_url()}/trail-list"
    text = _text([
        f"Your alert for {_place(alert)} has ended. The first night of the stay has passed "
        "and no opening came up for every night, so we've stopped checking.",
        f"  {_stay(alert)}",
        f"Planning another trip? Set a new alert from any overnight trail: {explore}",
    ], FOOTER)
    html = _html(
        preheader="The dates passed without an opening, so we've stopped checking.",
        heading="Your alert has ended",
        alert=alert,
        intro="The first night of this stay has passed and no opening came up for every night, "
              "so we've stopped checking.",
        button=("Find another trip", explore),
        after=[],
        footer=FOOTER,
    )
    return Email(to=alert.email, subject=subject, text=text, html=html)
