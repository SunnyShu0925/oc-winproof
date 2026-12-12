// Native Windows proof harness for openclaw#217717 / PR #217760.
// Calls the real allocateStaging/publishStaging from src/update/store.ts (path via argv[2]).
// Builds the Windows-style layout: dist junction -> pnpm store slot -> transitive junction
// -> native slot, using real NTFS junctions (reparse points), then:
//   hop 1: publish the prepared release and load native bytes through the whole chain
//   hop 2: prepare + publish a subsequent release over the same prefix and re-check both
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const storePath = path.resolve(process.argv[2]);
const store = await import(pathToFileURL(storePath).href);

console.log(`platform: ${process.platform} ${process.arch} node ${process.version}`);
console.log(`store module: ${storePath}`);

let failures = 0;
const prefix = await fs.mkdtemp(path.join(os.tmpdir(), "oc-harness-217717-"));

function check(label: string, ok: boolean) {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failures += 1;
}

async function buildLayout(releaseRoot: string, tag: string) {
  const storePkg = path.join(
    releaseRoot, "node_modules", ".pnpm", `@lancedb+native@1.0.0-${tag}`, "node_modules", "@lancedb", "native",
  );
  await fs.mkdir(storePkg, { recursive: true });
  await fs.writeFile(path.join(storePkg, "binding.node"), `native-bytes-${tag}`);
  const storeDep = path.join(
    releaseRoot, "node_modules", ".pnpm", `@lancedb+lancedb@1.0.0-${tag}`, "node_modules", "@lancedb", "lancedb",
  );
  await fs.mkdir(storeDep, { recursive: true });
  await fs.symlink(storePkg, path.join(storeDep, "native"), "junction");
  const linkParent = path.join(releaseRoot, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb");
  await fs.mkdir(linkParent, { recursive: true });
  await fs.symlink(storeDep, path.join(linkParent, "lancedb"), "junction");
  return {
    storePkg,
    storeDep,
    distLink: path.join(linkParent, "lancedb"),
    transitiveLink: path.join(storeDep, "native"),
    binding: path.join(linkParent, "lancedb", "native", "binding.node"),
    expected: `native-bytes-${tag}`,
  };
}

// Builds the explicit aa-outer -> zz-inner -> package chain that ClawSweeper requested.
// The names force aa-outer to be visited before zz-inner in a readdir walk.
async function buildChainFixture(releaseRoot: string, tag: string) {
  const pkg = path.join(releaseRoot, "vendor", `package-${tag}`);
  await fs.mkdir(pkg, { recursive: true });
  await fs.writeFile(path.join(pkg, "binding.node"), `chain-bytes-${tag}`);
  // inner: zz-inner -> staging package (directory junction)
  const inner = path.join(releaseRoot, "vendor", "zz-inner");
  await fs.symlink(pkg, inner, "junction");
  // outer: aa-outer -> staging zz-inner (directory junction; name sorts before zz-inner)
  const outer = path.join(releaseRoot, "vendor", "aa-outer");
  await fs.symlink(inner, outer, "junction");
  return { pkg, inner, outer };
}

async function buildControls(releaseRoot: string) {
  const ctlParent = path.join(releaseRoot, "dist", "extensions", "plugin", "node_modules");
  await fs.mkdir(ctlParent, { recursive: true });
  const vendor = path.join(releaseRoot, "dist", "vendor", "dep");
  await fs.mkdir(vendor, { recursive: true });
  const relRaw = path.relative(ctlParent, vendor);
  await fs.symlink(relRaw, path.join(ctlParent, "relative"), "dir");
  const external = path.join(prefix, "external", "dep");
  await fs.mkdir(external, { recursive: true });
  await fs.symlink(external, path.join(ctlParent, "external"), "junction");
  // Create the junction against a real directory, then retire it, so the link is guaranteed
  // to be creatable on Windows and dangling exactly like a stale build-time link.
  const danglingRaw = path.join(releaseRoot, "node_modules", "absent");
  await fs.mkdir(danglingRaw, { recursive: true });
  await fs.symlink(danglingRaw, path.join(ctlParent, "dangling"), "junction");
  await fs.rm(danglingRaw, { recursive: true, force: true });
  return { ctlParent, relRaw, external, danglingRaw };
}

async function show(label: string, link: string) {
  const raw = await fs.readlink(link);
  const resolved = path.resolve(path.dirname(link), raw);
  const exists = await fs.stat(resolved).then(() => true, () => false);
  const reparse = (await fs.lstat(link)).isSymbolicLink();
  console.log(`${label}: readlink=${raw}`);
  console.log(`${label}: resolved=${resolved} target-exists=${exists} lstat-isLink=${reparse}`);
  return { raw, resolved, exists, reparse };
}

// ---------- hop 1 ----------
const stage1 = await store.allocateStaging({ id: "candidate" }, prefix);
console.log(`hop1 staging root: ${stage1.path}`);
const layout1 = await buildLayout(stage1.releaseRoot, "h1");
const chain1 = await buildChainFixture(stage1.releaseRoot, "h1");
const controls1 = await buildControls(stage1.releaseRoot);
const release1 = await store.publishStaging(stage1);
console.log(`hop1 published root: ${release1}`);
console.log(`hop1 staging retired: ${await fs.stat(stage1.path).then(() => false, (e) => e.code === "ENOENT")}`);

const dist1 = await show("hop1 dist junction", path.join(release1, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb", "lancedb"));
const trans1 = await show("hop1 transitive store junction", path.join(release1, "node_modules", ".pnpm", "@lancedb+lancedb@1.0.0-h1", "node_modules", "@lancedb", "lancedb", "native"));
check("hop1 dist junction rebased into published release", !dist1.resolved.includes(".staging-") && dist1.exists && dist1.reparse);
check("hop1 transitive store junction rebased into published release", !trans1.resolved.includes(".staging-") && trans1.exists && trans1.reparse);

const ctlParent1 = controls1.ctlParent.replace(stage1.releaseRoot, release1);
const rel1 = await show("hop1 control relative", path.join(ctlParent1, "relative"));
const ext1 = await show("hop1 control external", path.join(ctlParent1, "external"));
const dang1 = await show("hop1 control dangling", path.join(ctlParent1, "dangling"));
check("hop1 relative link left verbatim", rel1.raw === controls1.relRaw && rel1.exists);
check("hop1 external link left verbatim", ext1.raw === controls1.external && ext1.exists);
check("hop1 dangling link left verbatim (no throw)", dang1.raw === controls1.danglingRaw);

async function loadChain(binding: string, expected: string, label: string) {
  try {
    const bytes = await fs.readFile(binding, "utf8");
    check(`${label} (bytes=${JSON.stringify(bytes)})`, bytes === expected);
  } catch (e) {
    check(`${label} (${(e as NodeJS.ErrnoException).code})`, false);
  }
}
await loadChain(
  path.join(release1, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb", "lancedb", "native", "binding.node"),
  "native-bytes-h1",
  "hop1 native bytes load through dist->store->native chain",
);

// ---------- chain fixture: aa-outer -> zz-inner -> package ----------
async function checkChain(releaseRoot: string, tag: string, hopLabel: string) {
  const publishedOuter = path.join(releaseRoot, "vendor", "aa-outer");
  const publishedInner = path.join(releaseRoot, "vendor", "zz-inner");

  const outerInfo = await show(`${hopLabel} chain aa-outer`, publishedOuter);
  const innerInfo = await show(`${hopLabel} chain zz-inner`, publishedInner);

  check(`${hopLabel} chain zz-inner rebased out of staging`,
    !innerInfo.resolved.includes(".staging-") && innerInfo.exists && innerInfo.reparse);
  check(`${hopLabel} chain aa-outer rebased out of staging`,
    !outerInfo.resolved.includes(".staging-") && outerInfo.exists && outerInfo.reparse);

  // Both hops must remain directory-traversable: stat follows the link to the resolved target.
  const outerIsDir = await fs.stat(publishedOuter).then((s) => s.isDirectory()).catch(() => false);
  const innerIsDir = await fs.stat(publishedInner).then((s) => s.isDirectory()).catch(() => false);
  check(`${hopLabel} chain aa-outer is a directory through the link`, outerIsDir);
  check(`${hopLabel} chain zz-inner is a directory through the link`, innerIsDir);

  // On Windows, report the NTFS LinkType so the log shows "Junction" explicitly.
  if (process.platform === "win32") {
    const { execSync } = await import("node:child_process");
    for (const [name, p] of [["aa-outer", publishedOuter], ["zz-inner", publishedInner]] as const) {
      try {
        const lt = execSync(`powershell -NoProfile -Command "(Get-Item -Force '${p}').LinkType"`, { encoding: "utf8" }).trim();
        console.log(`${hopLabel} chain ${name} LinkType=${lt}`);
        check(`${hopLabel} chain ${name} LinkType is Junction`, lt === "Junction");
      } catch { console.log(`${hopLabel} chain ${name} LinkType=unknown`); }
    }
  }

  await loadChain(path.join(publishedOuter, "binding.node"), `chain-bytes-${tag}`, `${hopLabel} chain payload through aa-outer`);
}

await checkChain(release1, "h1", "hop1");

// ---------- hop 2: subsequent update over the same prefix ----------
const stage2 = await store.allocateStaging({ id: "candidate2" }, prefix);
console.log(`hop2 staging root: ${stage2.path}`);
await buildLayout(stage2.releaseRoot, "h2");
await buildChainFixture(stage2.releaseRoot, "h2");
await buildControls(stage2.releaseRoot);
const release2 = await store.publishStaging(stage2);
console.log(`hop2 published root: ${release2}`);
console.log(`hop2 staging retired: ${await fs.stat(stage2.path).then(() => false, (e) => e.code === "ENOENT")}`);

const dist2 = await show("hop2 dist junction", path.join(release2, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb", "lancedb"));
const trans2 = await show("hop2 transitive store junction", path.join(release2, "node_modules", ".pnpm", "@lancedb+lancedb@1.0.0-h2", "node_modules", "@lancedb", "lancedb", "native"));
check("hop2 dist junction rebased into published release", !dist2.resolved.includes(".staging-") && dist2.exists && dist2.reparse);
check("hop2 transitive store junction rebased into published release", !trans2.resolved.includes(".staging-") && trans2.exists && trans2.reparse);
await loadChain(
  path.join(release2, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb", "lancedb", "native", "binding.node"),
  "native-bytes-h2",
  "hop2 native bytes load through dist->store->native chain",
);

await checkChain(release2, "h2", "hop2");

// hop-1 release must still be intact after the second update
const dist1again = await show("hop1 reference after hop2: dist junction", path.join(release1, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb", "lancedb"));
check("hop1 release stays intact after a subsequent update", dist1again.exists && !dist1again.resolved.includes(".staging-"));
await loadChain(
  path.join(release1, "dist", "extensions", "memory-lancedb", "node_modules", "@lancedb", "lancedb", "native", "binding.node"),
  "native-bytes-h1",
  "hop1 native bytes still load after hop2",
);

await fs.rm(prefix, { recursive: true, force: true });
console.log(failures === 0 ? "RESULT: PASS (exit 0)" : `RESULT: FAIL (${failures} checks, exit 1)`);
process.exit(failures === 0 ? 0 : 1);
