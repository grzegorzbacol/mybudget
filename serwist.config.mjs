// @ts-check
import { serwist } from "@serwist/next/config";

// Tryb „configurator” @serwist/next: działa z Turbopackiem, bo nie zależy od webpacka.
// `serwist build` uruchamiane po `next build` wstrzykuje manifest precache
// (.next/static/**, public/**, prerenderowane strony) do src/app/sw.ts i zapisuje public/sw.js.
export default serwist({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
});
