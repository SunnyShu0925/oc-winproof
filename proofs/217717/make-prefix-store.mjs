// Materializes the pre-fix variant of src/update/store.ts for the red arm.
// The pre-fix head (ebe314d) repaired only dist after the publish rename; reproduce exactly
// that call shape in a sibling file so module resolution stays identical to the fixed tree.
import fs from "node:fs";

const src = process.argv[2];
const dest = process.argv[3];
const fixedCall = "await rebaseStagingLinks(releaseRoot, staging.releaseRoot, releaseRoot);";
const prefixCall = 'await rebaseStagingLinks(path.join(releaseRoot, "dist"), staging.releaseRoot, releaseRoot);';

const original = fs.readFileSync(src, "utf8");
if (!original.includes(fixedCall)) {
  throw new Error(`fixed rebase call not found in ${src}`);
}
const patched = original
  .replace(fixedCall, prefixCall)
  .replace(
    "// Windows junctions record absolute staging paths that the rename retires, both in\n  // dist and inside the pnpm store's own dependency links; rebase every link in the\n  // release so bundled plugin deps stay resolvable through the whole chain.",
    '// Windows junctions record absolute staging paths that the rename retires;\n  // rebase them into the published release so bundled plugin deps stay resolvable.',
  )
  .replace(
    "/** Rewrites release links pointing into the retired staging tree; other links are left as-is. */",
    "/** Rewrites dist links pointing into the retired staging tree; other links are left as-is. */",
  );
if (patched === original || patched.includes(fixedCall)) {
  throw new Error("pre-fix patch did not apply");
}
fs.writeFileSync(dest, patched);
console.log(`pre-fix store materialized: ${dest}`);
console.log(`  rebase call: ${prefixCall}`);
