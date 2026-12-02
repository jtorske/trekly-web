"use client";

import { useEffect } from "react";
import { useAuth } from "@/components/AuthProvider";
import { writeSeen } from "@/lib/announcements";
import { markAnnouncementSeen } from "@/lib/announcementsApi";

/** Reading /whats-new counts as seeing them all, so the card doesn't repeat the newest one. */
export default function SeenOnVisit({ ids }: { ids: string[] }) {
  const { status } = useAuth();
  const newest = ids[0];
  const key = ids.join(",");

  useEffect(() => {
    writeSeen(globalThis.localStorage, key.split(","));
  }, [key]);

  useEffect(() => {
    // Seeing the newest marks every older one too (app/announcements.py).
    if (status === "signedIn" && newest) markAnnouncementSeen(newest).catch(() => undefined);
  }, [status, newest]);

  return null;
}
