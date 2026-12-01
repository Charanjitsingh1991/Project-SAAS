import type { MetadataRoute } from "next";

// Colors mirror --color-paper / --color-ink in globals.css.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/app",
    name: "saasmodels.tech",
    short_name: "saasmodels",
    description: "HR, CRM, finance and operations in one workspace.",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f4f1ea",
    theme_color: "#f4f1ea",
    categories: ["business", "productivity"],
    icons: [
      { src: "/pwa-icons/192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa-icons/512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa-icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Check in", short_name: "Check in", url: "/app/me", icons: [{ src: "/pwa-icons/192.png", sizes: "192x192", type: "image/png" }] },
      { name: "Request leave", short_name: "Leave", url: "/app/me#leave", icons: [{ src: "/pwa-icons/192.png", sizes: "192x192", type: "image/png" }] },
      { name: "Helpdesk tickets", short_name: "Tickets", url: "/app/helpdesk", icons: [{ src: "/pwa-icons/192.png", sizes: "192x192", type: "image/png" }] },
      { name: "Invoices", short_name: "Invoices", url: "/app/finance/invoices", icons: [{ src: "/pwa-icons/192.png", sizes: "192x192", type: "image/png" }] },
    ],
  };
}
