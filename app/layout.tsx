import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Connect Groups Dashboard",
  description: "Connect Groups signups, attendance, and serving — by campus.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
