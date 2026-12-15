// Po `npm install` w katalogu synchronizowanym przez iCloud Drive (macOS) przenosi
// node_modules do node_modules.nosync i zostawia dowiązanie. iCloud pomija katalogi
// z końcówką ".nosync", więc zależności nie są wysyłane do chmury ani „odchudzane”
// (pliki dataless), co psuło vitest, eslint i next build. npm przy instalacji zastępuje
// dowiązanie prawdziwym katalogiem, dlatego skrypt działa jako postinstall.
// Poza macOS i poza iCloud (np. build w Dockerze) nic nie robi.
import { existsSync, lstatSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const inICloud = /com~apple~CloudDocs|Mobile Documents/.test(root);
if (process.platform !== "darwin" || !inICloud) process.exit(0);

const real = join(root, "node_modules");
const nosync = join(root, "node_modules.nosync");

if (!existsSync(real) || lstatSync(real).isSymbolicLink()) process.exit(0);

try {
  if (existsSync(nosync)) rmSync(nosync, { recursive: true, force: true });
  renameSync(real, nosync);
  symlinkSync("node_modules.nosync", real);
  console.log("node_modules → node_modules.nosync (poza synchronizacją iCloud)");
} catch (error) {
  console.warn("nosync-node-modules: nie udało się przenieść node_modules:", error.message);
}
