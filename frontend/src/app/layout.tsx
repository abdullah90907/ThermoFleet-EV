import "maplibre-gl/dist/maplibre-gl.css";
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ThermoFleet EV — Microclimate Navigation & Fleet Dispatch",
  description:
    "Enterprise electrothermal routing engine that fuses FortyGuard 20m ground-temperature intelligence with graph-based navigation to protect EV batteries, optimize HVAC energy, and safeguard drivers in extreme heat corridors.",
  keywords: [
    "ThermoFleet",
    "EV fleet",
    "FortyGuard",
    "microclimate",
    "thermal routing",
    "hackathon",
  ],
  authors: [
    {
      name: "Abdullah Siddique",
      url: "https://abdullah-siddique-dev.netlify.app/",
    },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
      </head>
      <body className="bg-slate-950 text-slate-100 antialiased" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
