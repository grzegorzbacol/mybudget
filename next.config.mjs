import withPWA from "next-pwa";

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

export default withPWA({
  dest: "public",
  register: true,
  skipWaiting: true,
  disable: process.env.NODE_ENV === "development",
})(nextConfig);
