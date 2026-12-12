import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Inventory of live OpenClaw state databases: identity (path/size/mtime), table
// count, PRAGMA user_version and schema_meta rows. Used at T, T+1 and T+2 so the
// upgrade story can show the same database files surviving both published releases.
const [stateDir, label = "T"] = process.argv.slice(2);

if (!stateDir) {
  console.log(`DB_INVENTORY ${label} usage: db-inventory.mjs <stateDir> <label>`);
  process.exit(2);
}

const extensions = new Set([".sqlite", ".sqlite3", ".db"]);
const skipDirs = new Set(["node_modules", "releases", ".staging-candidate"]);
const found = [];

function walk(dir, depth) {
  if (depth > 6 || found.length > 40) return;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name) || entry.name.startsWith(".staging-")) continue;
      walk(full, depth + 1);
      continue;
    }
    if (!entry.isFile() || !extensions.has(path.extname(entry.name).toLowerCase())) continue;
    found.push(full);
  }
}

walk(stateDir, 0);
console.log(`DB_INVENTORY ${label} count=${found.length}`);

// The gateway service holds these databases open while the proof runs, so a direct
// read-only handle can be rejected by the OS lock. Falling back to a side copy keeps
// the schema numbers attributable without stopping or restarting the serving process.
function openReadonly(file) {
  try {
    return { db: new DatabaseSync(file, { readOnly: true }), via: "live" };
  } catch (err) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-db-probe-"));
    const copy = path.join(dir, path.basename(file));
    fs.copyFileSync(file, copy);
    for (const suffix of ["-wal", "-shm"]) {
      if (fs.existsSync(`${file}${suffix}`)) fs.copyFileSync(`${file}${suffix}`, `${copy}${suffix}`);
    }
    return { db: new DatabaseSync(copy, { readOnly: true }), via: "copy" };
  }
}

for (const full of found) {
  const name = path.basename(full);
  let stat = null;
  try {
    stat = fs.statSync(full);
  } catch {
    /* reported by the open attempt below */
  }
  const identity = stat ? `size=${stat.size} mtime=${stat.mtime.toISOString()}` : "size=unreadable";
  try {
    const { db, via } = openReadonly(full);
    const tables = db
      .prepare("select name from sqlite_master where type='table' order by name")
      .all()
      .map((row) => row.name);
    let userVersion = "?";
    try {
      const row = db.prepare("pragma user_version").get();
      userVersion = String(Object.values(row)[0]);
    } catch {
      /* pragma unsupported on this handle */
    }
    let meta = "no-schema_meta";
    if (tables.includes("schema_meta")) {
      try {
        meta = JSON.stringify(db.prepare("select * from schema_meta order by rowid limit 6").all());
      } catch (err) {
        meta = `schema_meta-read-failed ${String(err.message).split("\n")[0]}`;
      }
    }
    const journal = fs.existsSync(`${full}-wal`) ? "wal-present" : "no-wal";
    console.log(
      `DB ${label} ${name} ${identity} ${journal} via=${via} tables=${tables.length} user_version=${userVersion} schema_meta=${meta.slice(0, 260)}`,
    );
    console.log(`DB ${label} ${name} TABLES ${tables.join(",").slice(0, 300)}`);
    db.close();
  } catch (err) {
    console.log(`DB ${label} ${name} ${identity} open-failed ${String(err.message).split("\n")[0]}`);
  }
}

const agent = found.find((full) => /agent/.test(path.basename(full)));
if (agent) {
  try {
    const { db } = openReadonly(agent);
    const tables = db
      .prepare("select name from sqlite_master where type='table' order by name")
      .all()
      .map((row) => row.name);
    const counts = [];
    let seeded = "no-seeded-marker-table";
    for (const table of tables) {
      try {
        const row = db.prepare(`select count(*) as n from "${table}"`).get();
        counts.push(`${table}=${Object.values(row)[0]}`);
      } catch {
        /* virtual or internal tables may reject count(*) */
      }
    }
    for (const table of tables) {
      if (!/memor|conversation|message/.test(table)) continue;
      try {
        const rows = db
          .prepare(`select * from "${table}" limit 400`)
          .all()
          .filter((row) => JSON.stringify(row).includes("seed-marker-T-217717"));
        if (rows.length) {
          seeded = `seed-marker-found ${table} rows=${rows.length} sample=${JSON.stringify(rows[0]).slice(0, 200)}`;
          break;
        }
      } catch {
        /* some tables carry generated or virtual columns that reject select * */
      }
    }
    console.log(`DB ${label} ROWS ${path.basename(agent)} ${counts.join(" ").slice(0, 400)}`);
    console.log(`DB ${label} SEEDED ${path.basename(agent)} ${seeded}`);
    db.close();
  } catch (err) {
    console.log(`DB ${label} ROWS open-failed ${String(err.message).split("\n")[0]}`);
  }
}

process.exit(0);
