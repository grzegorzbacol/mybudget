// Po `npm install` w katalogu synchronizowanym przez iCloud Drive (macOS) przenosi
// node_modules do deps.nosync/node_modules i zostawia dowiązanie. iCloud pomija katalogi
// z końcówką ".nosync" (z całą zawartością), więc zależności nie są wysyłane do chmury ani
// „odchudzane” (pliki dataless), co psuło vitest, eslint i next build. Realna ścieżka musi
// dalej zawierać segment "/node_modules/": Next/Turbopack rozwiązuje dowiązanie i bez niego
// bundluje pakiety serwera jak kod aplikacji. npm przy instalacji zastępuje dowiązanie
// prawdziwym katalogiem, dlatego skrypt działa jako postinstall. Poza macOS i poza iCloud
// (np. build w Dockerze) nic nie robi.
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const inICloud = /com~apple~CloudDocs|Mobile Documents/.test(root);
if (process.platform !== "darwin" || !inICloud) process.exit(0);

const real = join(root, "node_modules");
const nosyncDir = join(root, "deps.nosync");
const nosync = join(nosyncDir, "node_modules");

if (!existsSync(real) || lstatSync(real).isSymbolicLink()) process.exit(0);

try {
  if (existsSync(nosync)) rmSync(nosync, { recursive: true, force: true });
  mkdirSync(nosyncDir, { recursive: true });
  renameSync(real, nosync);
  symlinkSync("deps.nosync/node_modules", real);
  console.log("node_modules → deps.nosync/node_modules (poza synchronizacją iCloud)");
} catch (error) {
  console.warn("nosync-node-modules: nie udało się przenieść node_modules:", error.message);
}
