import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Replens — Side-View Squat Form Analysis",
  description: "Private, in-browser exercise form tracking and document-grounded coaching.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
