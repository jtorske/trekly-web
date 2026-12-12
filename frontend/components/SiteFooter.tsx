"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isFullPage } from "@/lib/onboarding";
import styles from "./SiteFooter.module.css";

/** The footer of every page but the landing page (which has only Privacy · Terms and the photo credit). */
export function FooterNotice({ className }: { className?: string }) {
  return (
    <footer className={className}>
      <p>© 2026 Jordan Torske. All rights reserved.</p>
      <p>Trekly™ and the Trekly logo are trademarks of Jordan Torske.</p>
      <p>
        Trail data and permit information may change. Always check with
        Parks Canada before your trip.
      </p>
      <nav aria-label="Hiking by place">
        <p>
          Hiking in <Link href="/parks/banff-national-park">Banff</Link>
          <span aria-hidden="true"> • </span>
          <Link href="/parks/jasper-national-park">Jasper</Link>
          <span aria-hidden="true"> • </span>
          <Link href="/parks/kananaskis-country">Kananaskis</Link>
          <span aria-hidden="true"> • </span>
          <Link href="/provinces/alberta">Alberta</Link>
          <span aria-hidden="true"> • </span>
          <Link href="/provinces/british-columbia">British Columbia</Link>
          <span aria-hidden="true"> • </span>
          <Link href="/parks">All parks</Link>
        </p>
      </nav>
      <p>
        <Link href="/privacy">Privacy Policy</Link>
        <span aria-hidden="true"> • </span>
        <Link href="/terms">Terms of Use</Link>
        <span aria-hidden="true"> • </span>
        <Link href="/whats-new">What&apos;s new</Link>
      </p>
    </footer>
  );
}

/** Site-wide footer: transparent, sitting straight on the page background. */
export default function SiteFooter() {
  const pathname = usePathname();
  // The landing page has its own small foot on the photo; the
  // Trail Journal is a single screen that never scrolls.
  if (pathname === "/" || pathname === "/journal" || isFullPage(pathname)) return null;
  // Profiles are one screen on desktop too, with the tab content scrolling.
  const shell = pathname === "/profile" || pathname.startsWith("/u/");
  // So is the gear page, from 1100px.
  const gearShell = pathname === "/gear";
  // Explore is one screen beside its map too, and in its phone map view.
  const explore = pathname === "/trail-list";
  // Activity is one screen from 1024px, with only the feed scrolling.
  const activity = pathname === "/activity";

  return (
    <FooterNotice
      className={`${styles.footer} ${shell ? styles.shellPage : ""} ${gearShell ? styles.gearShell : ""} ${
        explore ? styles.explorePage : ""
      } ${activity ? styles.activityShell : ""}`}
    />
  );
}
