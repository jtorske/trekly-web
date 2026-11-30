import type { Metadata } from "next";
import type { ReactNode } from "react";
import { handVariable } from "./fonts";

// Handwriting for journal notes and polaroid captions; loaded only here.

export const metadata: Metadata = {
  title: "Trail Journal",
  description: "Your private scrapbook of the trails you've hiked.",
};

export default function JournalLayout({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 flex-col" style={handVariable}>{children}</div>;
}
