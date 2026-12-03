"""Photographer credits from Wikimedia Commons, cleaned of text that isn't a name.

Commons' "Artist" field is whatever the photographer or uploader wrote. Flickr
imports carry the Flickr display name, and some accounts use a greeting as
that name ("Thank you for visiting my page from Canada"); hand-made Commons
pages often carry a signature ("Wheateater ( talk ) ( Uploads )"). Such text
would be credited on the trail page as if it were a name.

clean_credit() keeps a real name as it is (including Flickr's usual
"Name from Place"), drops signature links, and replaces a junk name with the
Flickr username from the photo's links, else the Commons uploader. The
licence and the link to the source page are credited separately, as before.
Standard library only, so the photo scripts can use it too.
"""

import html
import re

# Text that is a message, a notice or a link, not someone's name.
JUNK = re.compile(
    r"thank(s| you)|visit(ing)? my|my (page|photostream|flickr)|follow me|please|\bviews?\b|"
    r"https?:|www\.|copyright|all rights|not in the public domain|this file was created|unknown|"
    r"\b(author|photographer)\s*:",
    re.IGNORECASE,
)
# Commons signature links after a username: "( talk )", "(talk | contribs)", "( Uploads )".
SIGNATURE = re.compile(r"\(\s*(talk|contribs|contributions|uploads)\s*(\|\s*\w+\s*)*\)", re.IGNORECASE)
# flickr.com/photos/<username>/123 or flickr.com/people/<username>; an NSID looks like 92599451@N08.
FLICKR_ACCOUNT = re.compile(r"flickr\.com/(?:photos|people)/([A-Za-z0-9_@.-]+)", re.IGNORECASE)
NSID = re.compile(r"^\d+@N\d+$")
MAX_NAME = 80


def plain_text(value: str | None) -> str:
    text = re.sub(r"<[^>]+>", " ", value or "")
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def is_junk_credit(name: str | None) -> bool:
    """True if the credited name is empty, a signature, a message or a notice."""
    name = (name or "").strip()
    return not name or len(name) > MAX_NAME or bool(JUNK.search(name) or SIGNATURE.search(name))


def flickr_username(*html_values: str | None) -> str | None:
    """The Flickr account named in the photo's links: a username over a numeric NSID."""
    accounts = [m for value in html_values for m in FLICKR_ACCOUNT.findall(value or "")]
    named = [a for a in accounts if not NSID.match(a)]
    return (named or accounts or [None])[0]


def clean_credit(artist_html: str | None, credit_html: str | None = None, uploader: str | None = None) -> str | None:
    """The name to credit, or None if there is nothing usable.

    `artist_html` and `credit_html` are Commons' extmetadata Artist and Credit
    values (HTML, so their links can be read); `uploader` is the file's uploader.
    """
    name = re.sub(r"\s+", " ", SIGNATURE.sub(" ", plain_text(artist_html))).strip(" -,;")
    if not is_junk_credit(name):
        return name
    account = flickr_username(artist_html, credit_html)
    if account:
        return f"{account} on Flickr"
    # "davebloggs007 Thank you for visiting my page": the name before the message
    # (a crop or copy can have no Flickr link, and its uploader isn't the author).
    junk = JUNK.search(name)
    before = name[:junk.start()].strip(" -,;:.") if junk else ""
    if before and not is_junk_credit(before):
        return before
    if uploader and not is_junk_credit(uploader):
        return f"{uploader} on Wikimedia Commons"
    return None
