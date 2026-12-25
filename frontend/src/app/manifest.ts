import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", name: "Krikbuzz Live", short_name: "Krikbuzz",
    description: "Follow cricket matches and revisit saved scorecards offline.",
    start_url: "/", scope: "/", display: "standalone",
    background_color: "#F2F3E9", theme_color: "#102C2B",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
