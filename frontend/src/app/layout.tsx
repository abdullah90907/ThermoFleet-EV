import "maplibre-gl/dist/maplibre-gl.css";
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://thermofleet-ev-production.up.railway.app"),
  title: "ThermoFleet EV — Electrothermal Fleet Routing & Dispatch",
  description:
    "Full-stack microclimate navigation and multi-stop EV fleet dispatch platform combining live Open-Meteo telemetry, OSMnx electrothermal routing, battery pack thermal ODE modeling, 3D MapLibre GL visualization, and LangGraph AI dispatch.",
  keywords: [
    "ThermoFleet EV",
    "EV fleet dispatch",
    "electrothermal routing",
    "microclimate navigation",
    "OSMnx",
    "MapLibre GL",
    "FastAPI",
    "Next.js",
  ],
  authors: [
    {
      name: "Abdullah Siddique",
      url: "https://abdullahsiddique.cv/",
    },
  ],
  openGraph: {
    title: "ThermoFleet EV — Electrothermal Fleet Routing & Dispatch",
    description:
      "Live microclimate EV fleet routing, battery pack thermal simulation, 3D H3 heatmaps, and autonomous AI dispatch.",
    url: "https://thermofleet-ev-production.up.railway.app/",
    siteName: "ThermoFleet EV",
    type: "website",
  },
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
