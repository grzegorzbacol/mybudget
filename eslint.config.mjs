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
    "public/sw*.js",
    "public/sw*.js.map",
    "playwright-report/**",
    "test-results/**",
  ]),
  ...nextVitals,
  ...nextTs,
  {
    plugins: { "react-hooks": reactHooks },
    rules: {
      // Stan pochodny liczymy w renderze, synchronizację z propsami robimy podczas renderu
      // (porównanie z poprzednią wartością) albo przez ponowne montowanie, a źródła zewnętrzne
      // czytamy przez useSyncExternalStore / inicjalizator useState — efekt nie ustawia stanu.
      "react-hooks/set-state-in-effect": "error",
    },
  },
]);
