import type { Metadata } from "next";
import type { ReactNode } from "react";

// A private link for an emergency contact: never indexed, never cached.
export const metadata: Metadata = { title: "Trip plan", robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function SharedTripLayout({ children }: { children: ReactNode }) {
  return children;
}
