import type { Metadata } from "next";
import Link from "next/link";
import legal from "@/components/LegalPage.module.css";
import { formatAnnouncementDate, safeLink, type Announcement } from "@/lib/announcements";
import SeenOnVisit from "./SeenOnVisit";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "What's new",
  description: "New on Trekly: the latest features and updates for finding, planning and tracking hikes across Canada, from winter trails to trip plans and alerts.",
  alternates: { canonical: "/whats-new" },
};

// A new announcement shows within a few minutes, without a deploy.
export const revalidate = 300;

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

async function published(): Promise<Announcement[] | null> {
  try {
    const response = await fetch(`${API_BASE}/api/announcements`, {
      next: { revalidate },
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? ((await response.json()) as Announcement[]) : null;
  } catch {
    return null;
  }
}

export default async function WhatsNewPage() {
  const list = await published();
  return (
    <main className={legal.page}>
      <article className={legal.sheet}>
        <h1 className={legal.title}>What&apos;s new</h1>
        <p className={legal.summary}>New features and updates on Trekly, newest first.</p>
        {list === null ? (
          <p role="status">We couldn&apos;t load the updates just now. Try again in a moment.</p>
        ) : list.length === 0 ? (
          <p>Nothing here yet.</p>
        ) : (
          <ol className={styles.list}>
            {list.map((item) => {
              const link = safeLink(item.link_url);
              return (
                <li key={item.id} className={styles.item}>
                  <time className={styles.date} dateTime={item.published_at}>
                    {formatAnnouncementDate(item.published_at)}
                  </time>
                  <h2 id={`news-${item.id}`} className={styles.heading}>
                    {item.title}
                  </h2>
                  <p>{item.body}</p>
                  {link && item.link_label ? (
                    <p>
                      <Link href={link} className={styles.tryIt}>
                        {item.link_label}
                      </Link>
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        {list?.length ? <SeenOnVisit ids={list.map((item) => item.id)} /> : null}
      </article>
    </main>
  );
}
