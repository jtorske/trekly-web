import type { Metadata } from "next";
import type { ReactNode } from "react";

// Private plans: never indexed. The pages are client components, so the title lives here.
export const metadata: Metadata = { title: "Trekly Guide plans", robots: { index: false, follow: false } };

export default function GuidePlansLayout({ children }: { children: ReactNode }) {
  return children;
}
