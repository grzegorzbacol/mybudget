/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  images: {
    // Aplikacja nie używa next/image; wyłączony optymalizator zamyka publiczny endpoint /_next/image
    // (podatności w Next 14.x, w tym RCE w Image Optimization API przy self-hostingu).
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
      },
    ],
  },
};

// PWA: service worker jest budowany po `next build` przez `serwist build`
// (konfiguracja w serwist.config.mjs, źródło w src/app/sw.ts, rejestracja w src/app/layout.tsx).
export default nextConfig;
