// ClawHub registry fixture for the Control UI install-failure capture (PR #232212).
// Serves one catalog entry so the Plugins page has something to install, and returns
// 404 for that package's detail lookup so the install exits through the package-miss
// path that this PR changes. Every request is logged so the capture can prove which
// calls the real Gateway made.
import http from "node:http";
import fs from "node:fs";

const port = Number(process.argv[2] ?? 18999);
const logPath = process.argv[3] ?? "/tmp/clawhub-fixture.log";

const ENTRY = {
  name: "fixture-missing",
  displayName: "Fixture Missing Plugin",
  family: "code-plugin",
  summary: "Catalog entry whose package lookup returns 404.",
  latestVersion: "1.0.0",
  categories: [],
  isOfficial: false,
};

function log(line) {
  fs.appendFileSync(logPath, `${line}\n`);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  log(`${req.method} ${url.pathname}${url.search}`);

  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (url.pathname === "/api/v1/plugins/categories") {
    return json(200, { categories: [] });
  }
  if (url.pathname === "/api/v1/plugins/capabilities") {
    return json(200, { capabilities: [] });
  }
  if (url.pathname === "/api/v1/plugins/overview") {
    return json(200, { items: [ENTRY], categories: [] });
  }
  if (url.pathname === "/api/v1/plugins/search") {
    return json(200, { results: [{ package: ENTRY }] });
  }
  if (url.pathname === "/api/v1/plugins") {
    return json(200, { items: [ENTRY] });
  }
  // Catalog detail resolves, so the UI can offer Install; the install path's own
  // package lookup (no /detail suffix) returns 404 and drives the changed message.
  if (url.pathname === `/api/v1/packages/${ENTRY.name}/detail`) {
    return json(200, {
      package: { ...ENTRY, tags: {} },
      versions: { items: [{ version: ENTRY.latestVersion, createdAt: 1766000000000 }] },
    });
  }
  if (url.pathname === `/api/v1/packages/${ENTRY.name}`) {
    log(`-> 404 package miss for ${ENTRY.name}`);
    return json(404, { error: "package not found" });
  }
  if (url.pathname.startsWith("/api/v1/packages/")) {
    return json(404, { error: "package not found" });
  }
  return json(404, { error: "not found" });
});

server.listen(port, "127.0.0.1", () => {
  log(`fixture listening on ${port}`);
  console.log(`fixture listening on ${port}`);
});
