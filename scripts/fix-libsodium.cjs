/**
 * Fix libsodium ESM resolution issue in pnpm.
 *
 * pnpm isolates packages so libsodium-wrappers-sumo can't find
 * libsodium-sumo's ESM entry. This script creates a symlink to fix it.
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const pnpmDir = path.join(__dirname, "..", "node_modules", ".pnpm");

// Find the libsodium-wrappers-sumo ESM directory
try {
  const wrappersDir = execSync(
    `find "${pnpmDir}" -path "*/libsodium-wrappers-sumo/dist/modules-sumo-esm" -type d`,
    { encoding: "utf-8" },
  ).trim();

  const sumoFile = execSync(
    `find "${pnpmDir}" -path "*/libsodium-sumo/dist/modules-sumo-esm/libsodium-sumo.mjs" -type f`,
    { encoding: "utf-8" },
  ).trim();

  if (!wrappersDir || !sumoFile) {
    // Packages not present — nothing to fix
    process.exit(0);
  }

  const target = path.join(wrappersDir, "libsodium-sumo.mjs");
  if (!fs.existsSync(target)) {
    fs.symlinkSync(sumoFile, target);
    console.log("fix-libsodium: symlink created for ESM compatibility");
  }
} catch {
  // Not a fatal error — the fix is only needed for ESM usage
}
