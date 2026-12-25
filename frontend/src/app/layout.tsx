import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import "@fontsource/barlow-condensed/latin-800-italic.css";
import "./globals.css";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "Krikbuzz Live | Match dashboard",
  description: "Browse cricket matches and follow the latest scores on Krikbuzz Live.",
};
export const viewport: Viewport = { viewportFit: "cover" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={GeistSans.variable}>
      <body><Shell>{children}</Shell></body>
    </html>
  );
}
