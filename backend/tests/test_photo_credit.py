"""Photographer credits that aren't names are replaced (app/photo_credit.py)."""

import pytest

from app.photo_credit import clean_credit, flickr_username, is_junk_credit

GREETING = ('<a rel="nofollow" class="external text" href="https://www.flickr.com/people/92599451@N08">'
            'Thank you for visiting my page</a> from Canada')
FLICKR_PHOTO = ('<a rel="nofollow" class="external text" '
                'href="https://www.flickr.com/photos/davebloggs007/33514776012/">Johnson Canyon Alberta Canada</a>')


@pytest.mark.parametrize("name", [
    "Thank you for visiting my page from Canada",
    "Thank you for visiting my page. from Calgary, Canada",
    "davebloggs007 Thank you for visiting my page from Canada",
    "Wheateater ( talk ) ( Uploads )",
    "This file was created by Thomas Tunsch . It is not in the public domain and use of this file",
    "Please follow me on Instagram",
    "",
    None,
])
def test_messages_signatures_and_notices_are_not_names(name):
    assert is_junk_credit(name)


@pytest.mark.parametrize("name", [
    "Ron Cogswell from Arlington, Virginia, USA",  # Flickr's usual "Name from Place" is a name
    "Mk170101 (Kai Srinivasan-Medina & Nayantara Srinivasan-Medina)",
    "Christoph Strässler from Oberdorf BL, Schweiz",
    "Jakub Fryš",
    "Yellowstone National Park",
    "Erik Lizee - Free to All",
])
def test_real_names_are_kept(name):
    assert not is_junk_credit(name)
    assert clean_credit(name) == name


def test_a_greeting_becomes_the_flickr_username_over_the_numeric_id():
    assert flickr_username(GREETING, FLICKR_PHOTO) == "davebloggs007"
    assert clean_credit(GREETING, FLICKR_PHOTO, "Artix Kreiger 2") == "davebloggs007 on Flickr"


def test_only_a_numeric_flickr_id_is_still_the_account():
    assert clean_credit(GREETING, None, None) == "92599451@N08 on Flickr"


def test_without_a_flickr_link_the_uploader_is_credited():
    assert clean_credit("Thank you for visiting", None, "Some Uploader") == "Some Uploader on Wikimedia Commons"


def test_a_name_before_the_message_beats_the_uploader():
    # File:Mount Smuts.jpg is someone else's crop of a davebloggs007 photo: the author is credited.
    assert clean_credit("davebloggs007 Thank you for visiting my page from Canada", None, "Ron Clausen") == "davebloggs007"


def test_a_signature_keeps_the_username():
    signed = ('<a href="//commons.wikimedia.org/wiki/User:Wheateater">Wheateater</a> '
              '( <a href="//commons.wikimedia.org/wiki/User_talk:Wheateater">talk</a> ) '
              '( <a href="//commons.wikimedia.org/wiki/Special:ListFiles/Wheateater">Uploads</a> )')
    assert clean_credit(signed) == "Wheateater"


def test_nothing_usable_gives_none():
    assert clean_credit("Thank you for visiting my page", None, None) is None
