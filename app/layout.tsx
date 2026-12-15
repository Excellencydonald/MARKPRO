
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "MARKPRO | Objective Examination Marking System",
  description:
    "MARKPRO is an offline-first objective examination marking system for teachers and schools.",
  applicationName: "MARKPRO",
  keywords: [
    "MARKPRO",
    "objective examination",
    "exam marking",
    "school assessment",
    "OMR",
  ],
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#080d1a",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
