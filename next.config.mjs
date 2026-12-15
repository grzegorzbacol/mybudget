/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
      },
    ],
  },
};

// PWA: service worker jest budowany po `next build` przez `serwist build`
// (konfiguracja w serwist.config.js, źródło w src/app/sw.ts, rejestracja w src/app/layout.tsx).
export default nextConfig;
