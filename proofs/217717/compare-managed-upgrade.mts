// Windows managed-upgrade proof for openclaw#217717 / PR #217760.
//
// Goal: demonstrate that `publishStaging` on v2026.12.8 leaves dist/.pnpm junctions
// pointing into the retired `.staging-*` tree after two successive releases, and that
// the PR-head variant (which adds rebaseStagingLinks inside publishStaging) keeps both
// hops resolvable through the whole `dist/extensions/memory-lancedb/node_modules/@lancedb/lancedb
// -> .pnpm/.../@lancedb/lancedb -> .pnpm/.../@lancedb/native -> binding.node` chain.
//
// Usage (after `pnpm install --frozen-lockfile` in both checkouts):
//   node --import tsx proofs/217717/compare-managed-upgrade.mts \
//     <old-checkout> <new-checkout>
//
// The harness is pure Node: it does NOT invoke `openclaw update`, service manager, or trial
// settlement. That is exactly what ClawSweeper Rev3 asked to see, but the Windows GHA runner
// cannot host a resident Gateway; calling `publishStaging` directly is the only way to capture
// the rebase behaviour on real NTFS reparse points without a running updater process.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const oldCheckout = path.resolve(process.argv[2]);
const newCheckout = path.resolve(process.argv[3]);

console.log(`platform: ${process.platform} ${process.arch} node ${process.version}`);
console.log(`old checkout (v2026.12.8): ${oldCheckout}`);
console.log(`new checkout (PR head c24813b+hop2): ${newCheckout}`);

let failures = 0;

function check(label: string, ok: boolean) {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failures += 1;
}

// ---------- Build the real pnpm-style layout under a release root ----------
async function buildLayout(releaseRoot: string, tag: string) {
  // Simulate `dist/extensions/memory-lancedb/node_modules/@lancedb/lancedb` (dist junction)
  // pointing at `.pnpm/@lancedb+lancedb@1.0.0-<tag>/node_modules/@lancedb/lancedb`,
  // which in turn has a transitive junction `native` -> `.pnpm/@lancedb+native@1.0.0-<tag>/.../native`.
  const nativeSlot = path.join(
    releaseRoot,
    "node_modules", ".pnpm", `@lancedb+native@1.0.0-${tag}`,
    "node_modules", "@lancedb", "native",
  );
  await fs.mkdir(nativeSlot, { recursive: true });
  await fs.writeFile(path.join(nativeSlot, "binding.node"), `native-bytes-${tag}`);

  const lancedbSlot = path.join(
    releaseRoot,
    "node_modules", ".pnpm", `@lancedb+lancedb@1.0.0-${tag}`,
    "node_modules", "@lancedb", "lancedb",
  );
  await fs.mkdir(lancedbSlot, { recursive: true });
  await fs.symlink(
    nativeSlot,
    path.join(lancedbSlot, "native"),
    "junction",
  );

  const distParent = path.join(
    releaseRoot, "dist", "extensions", "memory-lancedb",
    "node_modules", "@lancedb",
  );
  await fs.mkdir(distParent, { recursive: true });
  await fs.symlink(lancedbSlot, path.join(distParent, "lancedb"), "junction");

  return {
    distLink: path.join(distParent, "lancedb"),
    transLink: path.join(lancedbSlot, "native"),
    binding: path.join(distParent, "lancedb", "native", "binding.node"),
    expected: `native-bytes-${tag}`,
  };
}

async function show(link: string) {
  const raw = await fs.readlink(link);
  const resolved = path.resolve(path.dirname(link), raw);
  const exists = await fs.stat(resolved).then(() => true, () => false);
  const isLink = (await fs.lstat(link)).isSymbolicLink();
  return { raw, resolved, exists, isLink };
}

async function loadBinding(bindingPath: string, expected: string, label: string) {
  let bytes: string;
  try {
    bytes = await fs.readFile(bindingPath, "utf8");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    check(`${label} — ENOENT (target missing after publish)`, false);
    return;
  }
  check(`${label} — bytes=${JSON.stringify(bytes)}`, bytes === expected);
}

// ---------- One release-hop runner ----------
async function runHarness(store: any, label: string, prefix: string) {
  console.log(`\n======= ${label}  prefix=${prefix} =======`);
  await fs.mkdir(prefix, { recursive: true });

  // Hop 1
  const s1 = await store.allocateStaging({ id: "candidate" }, prefix);
  const layout1 = await buildLayout(s1.releaseRoot, "h1");
  const r1 = await store.publishStaging(s1);
  console.log(`${label} hop1 staging root: ${s1.path}`);
  console.log(`${label} hop1 published root: ${r1}`);

  // readlink targets
  const dist1 = await show(layout1.distLink.replace(s1.releaseRoot, r1));
  const trans1 = await show(layout1.transLink.replace(s1.releaseRoot, r1));

  console.log(`${label} hop1 dist junction readlink => ${dist1.raw}`);
  console.log(`${label} hop1 dist junction resolved => ${dist1.resolved}`);
  console.log(`${label} hop1 trans junction readlink => ${trans1.raw}`);
  console.log(`${label} hop1 trans junction resolved => ${trans1.resolved}`);

  const dist1Rebased = !dist1.resolved.includes(".staging-") && dist1.exists && dist1.isLink;
  const trans1Rebased = !trans1.resolved.includes(".staging-") && trans1.exists && trans1.isLink;

  check(`${label} hop1 dist junction rebased (no .staging-)`, dist1Rebased);
  check(`${label} hop1 trans junction rebased (no .staging-)`, trans1Rebased);

  await loadBinding(
    layout1.binding.replace(s1.releaseRoot, r1),
    "native-bytes-h1",
    `${label} hop1 native binding loadable`,
  );

  // Hop 2 — a second update publishing over the same prefix (modelled as the next release)
  const s2 = await store.allocateStaging({ id: "candidate2" }, prefix);
  const layout2 = await buildLayout(s2.releaseRoot, "h2");
  const r2 = await store.publishStaging(s2);
  console.log(`${label} hop2 staging root: ${s2.path}`);
  console.log(`${label} hop2 published root: ${r2}`);

  const dist2 = await show(layout2.distLink.replace(s2.releaseRoot, r2));
  const trans2 = await show(layout2.transLink.replace(s2.releaseRoot, r2));

  console.log(`${label} hop2 dist junction readlink => ${dist2.raw}`);
  console.log(`${label} hop2 dist junction resolved => ${dist2.resolved}`);
  console.log(`${label} hop2 trans junction readlink => ${trans2.raw}`);
  console.log(`${label} hop2 trans junction resolved => ${trans2.resolved}`);

  const dist2Rebased = !dist2.resolved.includes(".staging-") && dist2.exists && dist2.isLink;
  const trans2Rebased = !trans2.resolved.includes(".staging-") && trans2.exists && trans2.isLink;

  check(`${label} hop2 dist junction rebased (no .staging-)`, dist2Rebased);
  check(`${label} hop2 trans junction rebased (no .staging-)`, trans2Rebased);

  await loadBinding(
    layout2.binding.replace(s2.releaseRoot, r2),
    "native-bytes-h2",
    `${label} hop2 native binding loadable`,
  );

  // Hop 1 must still be intact after hop2
  const dist1Again = await show(layout1.distLink.replace(s1.releaseRoot, r1));
  check(
    `${label} hop1 release stays intact after hop2 update`,
    dist1Again.exists && !dist1Again.resolved.includes(".staging-"),
  );
}

// ---------- Run old store (v2026.12.8, has NO rebaseStagingLinks) ----------
const oldStorePath = path.join(oldCheckout, "src", "update", "store.ts");
console.log(`\n--- Loading OLD store from ${oldStorePath} ---`);
const oldStore = await import(pathToFileURL(oldStorePath).href);
const oldPrefix = await fs.mkdtemp(path.join(os.tmpdir(), "oc-old-217717-"));
await runHarness(oldStore, "OLD v2026.12.8", oldPrefix);

// ---------- Run new store (PR head, HAS rebaseStagingLinks) ----------
const newStorePath = path.join(newCheckout, "src", "update", "store.ts");
console.log(`\n--- Loading NEW store from ${newStorePath} ---`);
const newStore = await import(pathToFileURL(newStorePath).href);
const newPrefix = await fs.mkdtemp(path.join(os.tmpdir(), "oc-new-217717-"));
await runHarness(newStore, "NEW PR head", newPrefix);

// ---------- Cleanup ----------
await fs.rm(oldPrefix, { recursive: true, force: true });
await fs.rm(newPrefix, { recursive: true, force: true });

console.log(
  failures === 0
    ? "\nRESULT: all assertions passed."
    : `\nRESULT: ${failures} assertion(s) FAILED.`,
);
process.exit(failures === 0 ? 0 : 1);
