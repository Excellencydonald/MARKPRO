import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "MARKPRO — Examination Marking",
  description: "Offline-first objective examination marking and results management."
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}