import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import reactHooks from "eslint-plugin-react-hooks";

export default defineConfig([
  globalIgnores([
    ".next/**",
    "node_modules/**",
    "**/deps.nosync/**",
    // worktree'y sesji Claude leżą w .claude/ wewnątrz repo (własne src i zależności)
    ".claude/**",
    "public/sw.js",
    "public/sw.js.map",
    "playwright-report/**",
    "test-results/**",
  ]),
  ...nextVitals,
  ...nextTs,
  {
    plugins: { "react-hooks": reactHooks },
    rules: {
      // Tymczasowo (zalecenie z przewodnika migracji Next 16): nowa reguła react-hooks v7
      // zgłasza ~28 miejsc; migracja efektów ustawiających stan to osobne zadanie.
      "react-hooks/set-state-in-effect": "warn",
    },
  },
]);
