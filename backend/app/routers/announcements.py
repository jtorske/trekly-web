"""What's new (app/announcements.py).

    GET /api/announcements                    every published one, newest first (public)
    GET /api/me/announcements/unseen          the one card to show this user, or null
    PUT /api/me/announcements/{id}/seen       they've seen it (and every older one)

Signed-out visitors' "seen" lives in their browser; the card picks from the
public list.
"""

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app import announcements as rules
from app.auth import CurrentUser, get_current_user
from app.database import get_db

router = APIRouter(prefix="/api/announcements", tags=["announcements"])
me_router = APIRouter(prefix="/api/me/announcements", tags=["account"])


class AnnouncementOut(BaseModel):
    id: str
    title: str
    body: str
    link_url: str | None
    link_label: str | None
    published_at: datetime

    model_config = {"from_attributes": True}


class UnseenOut(BaseModel):
    announcement: AnnouncementOut | None


@router.get("", response_model=list[AnnouncementOut])
def list_announcements(response: Response, db: Session = Depends(get_db)):
    # The same for everyone; a new one may take a few minutes to appear.
    response.headers["Cache-Control"] = "public, max-age=300"
    return rules.published(db)


@me_router.get("/unseen", response_model=UnseenOut)
def get_unseen(response: Response, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return UnseenOut(announcement=rules.unseen(db, user.id))


@me_router.put("/{announcement_id}/seen", status_code=status.HTTP_204_NO_CONTENT)
def mark_seen(announcement_id: str, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if not rules.mark_seen(db, user.id, announcement_id):
        raise HTTPException(status_code=404, detail="That announcement isn't available.")
    rules.commit_quietly(db)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
