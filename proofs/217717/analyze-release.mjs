// Classifies dependency links inside a published OpenClaw release.
//
// Runs under the release's own Node so long paths and reparse points are read the
// same way the loader reads them. PowerShell's Test-Path re-checks paths against the
// legacy 260-character limit, which reports existing targets as missing.
//
// Usage: node analyze-release.mjs <releaseRoot>
// Prints one JSON object plus a short human summary.

import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? "");
if (!fs.existsSync(root)) {
  console.log(JSON.stringify({ root, error: "missing-release" }));
  process.exit(2);
}

const STAGING = `${path.sep}.staging-`;

/** Iterative walk: never follows a link, so the tree stays the published release. */
function walk(start) {
  const out = [];
  const stack = [start];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let stat;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) {
        out.push(full);
        continue;
      }
      if (stat.isDirectory()) {
        stack.push(full);
      }
    }
  }
  return out;
}

const links = walk(root);
const buckets = { rebased: [], intoStaging: [], missing: [], external: [] };

for (const link of links) {
  let target;
  try {
    target = fs.readlinkSync(link);
  } catch {
    buckets.missing.push({ link, target: null, reason: "unreadable" });
    continue;
  }
  const absolute = path.resolve(path.dirname(link), target);
  const exists = fs.existsSync(absolute);
  const insideRelease = absolute.startsWith(root + path.sep);
  if (absolute.includes(STAGING)) {
    buckets.intoStaging.push({ link: path.relative(root, link), target: absolute });
  } else if (!insideRelease) {
    buckets.external.push({ link: path.relative(root, link), target: absolute, exists });
  } else if (!exists) {
    buckets.missing.push({ link: path.relative(root, link), target: absolute, reason: "target-absent" });
  } else {
    buckets.rebased.push({ link: path.relative(root, link), target: absolute });
  }
}

const probe = (needle) =>
  buckets.intoStaging.filter((entry) => entry.link.includes(needle)).length;

const summary = {
  root,
  totalLinks: links.length,
  intoStaging: buckets.intoStaging.length,
  missingTargets: buckets.missing.length,
  externalTargets: buckets.external.length,
  insideRelease: buckets.rebased.length,
  memoryLancedbIntoStaging: probe("memory-lancedb"),
  samples: {
    intoStaging: buckets.intoStaging.slice(0, 3),
    missing: buckets.missing.slice(0, 3),
  },
};

console.log(JSON.stringify(summary, null, 2));
console.log(
  `SUMMARY total=${summary.totalLinks} into_staging=${summary.intoStaging} ` +
    `missing=${summary.missingTargets} external=${summary.externalTargets} inside=${summary.insideRelease}`,
);
process.exit(summary.intoStaging === 0 && summary.missingTargets === 0 ? 0 : 1);
