import fs from "node:fs";

// `openclaw update --json` writes its report as a pretty-printed root object, but the
// captured log also carries SQLite and launcher preamble lines. Pull the first
// top-level object that looks like an update report so the outcome stays readable.
const [file] = process.argv.slice(2);

if (!file) {
  console.log("usage: read-update-report.mjs <logPath>");
  process.exit(2);
}

let raw = "";
try {
  raw = fs.readFileSync(file, "utf8");
} catch {
  console.log("log-missing");
  process.exit(0);
}

for (const match of raw.matchAll(/^\{/gm)) {
  try {
    const doc = JSON.parse(raw.slice(match.index));
    if (doc && typeof doc === "object" && ("phase" in doc || "status" in doc)) {
      const fields = [doc.phase, doc.status, doc.reason].filter((value) => typeof value === "string" && value);
      console.log(fields.join("/") || `json-keys=${Object.keys(doc).slice(0, 8).join(",")}`);
      process.exit(0);
    }
  } catch {
    /* keep scanning for the real report */
  }
}

console.log("log-no-update-report");
