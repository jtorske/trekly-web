import type { Metadata } from "next";
import { preconnect } from "react-dom";
import "./globals.css";
import { fontVariables } from "./fonts";
import { Analytics } from "@vercel/analytics/next";
import { AuthProvider } from "@/components/AuthProvider";
import Navbar from "@/components/Navbar";
import PublicProfileNotice from "@/components/PublicProfileNotice";
import WhatsNewCard from "@/components/WhatsNewCard";
import SiteFooter from "@/components/SiteFooter";
import RankCelebration from "@/components/RankCelebration";
import MilestoneWatcher from "@/components/MilestoneWatcher";
import VisitStreakWatcher from "@/components/VisitStreakWatcher";
import Toaster from "@/components/Toaster";
import TopoBackground from "@/components/TopoBackground";
import OnboardingGate from "@/components/OnboardingGate";
import PageMemory from "@/components/PageMemory";
import { isIndexable, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";

// Display/heading font (Fraunces): organic, editorial character that
// complements the hand-drawn Trekly logo. UI/body font (DM Sans): clean and
// highly readable. Both are served from the repo; see app/fonts.ts.

// Search Console is already verified for the production domain with this
// token; GOOGLE_SITE_VERIFICATION (Vercel env var) overrides it when set.
const GOOGLE_VERIFICATION = process.env.GOOGLE_SITE_VERIFICATION || "eJGo3TdpJRHqJkDda3P2iOGgFzMYuAyD1PL2CKOlvAQ";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_TITLE,
    // Every other page sets its own title; this adds the brand: "Privacy Policy | Trekly".
    template: "%s | Trekly",
  },
  description: "Find Canada's best hikes, from day trips to multi-night routes. Check backcountry campsites, plan your trip and pack the right gear.",
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    locale: "en_CA",
    // The card itself is app/opengraph-image.tsx (trail pages and profiles have their own).
  },
  twitter: { card: "summary_large_image" },
  // Previews and local builds are never indexed (see lib/site.ts).
  ...(isIndexable() ? {} : { robots: { index: false, follow: false } }),
  verification: { google: GOOGLE_VERIFICATION },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Trail photos and avatars come from Supabase Storage: open that
  // connection while the HTML is still arriving, not when the first <img>
  // is found (saves a DNS + TCP + TLS round trip on Explore's first photo).
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) preconnect(process.env.NEXT_PUBLIC_SUPABASE_URL);
  return (
    <html lang="en" className="h-full" style={fontVariables}>
      <body className="flex min-h-full flex-col overflow-x-hidden">
        <AuthProvider>
          <Navbar />

          <TopoBackground />
          {/* At least one (small) viewport tall, so the footer credit always
              starts below the first screen and full-height heroes stay full. */}
          <div className="flex min-h-svh flex-1 flex-col">
            <OnboardingGate>{children}</OnboardingGate>
          </div>
          <SiteFooter />
          <PublicProfileNotice />
          <WhatsNewCard />
          <Toaster />
          <RankCelebration />
          <MilestoneWatcher />
          <VisitStreakWatcher />
          <PageMemory />
        </AuthProvider>
        {/* Vercel Web Analytics: page views, posted same-origin to /_vercel/insights. */}
        <Analytics />
      </body>
    </html>
  );
}
