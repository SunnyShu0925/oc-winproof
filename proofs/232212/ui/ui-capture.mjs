// Control UI install-failure capture for PR #232212.
// Drives the real Gateway's Control UI: search for the fixture catalog entry, install it
// (its ClawHub package lookup 404s), and capture the failure popover collapsed + expanded.
import { chromium } from "playwright";
import fs from "node:fs";

const base = process.argv[2] ?? "http://127.0.0.1:19191";
const token = process.argv[3] ?? "proof-token-232212";
const outDir = process.argv[4] ?? "/tmp/ui-capture";
const tag = process.argv[5] ?? "arm";
fs.mkdirSync(outDir, { recursive: true });

const notes = [];
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
page.on("console", (m) => {
  const t = m.text();
  if (/plugins|install|error|fail/i.test(t)) notes.push(`console: ${t.slice(0, 300)}`);
});

await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(8000);

// Dump the interactive surface so selectors can be verified from the log.
const dom = await page.evaluate(() => {
  const inputs = [...document.querySelectorAll("input")].map((el) => ({
    type: el.getAttribute("type"),
    placeholder: el.getAttribute("placeholder"),
    cls: el.className,
  }));
  const buttons = [...document.querySelectorAll("button")].slice(0, 40).map((el) => ({
    text: (el.textContent ?? "").trim().slice(0, 40),
    aria: el.getAttribute("aria-label"),
  }));
  const links = [...document.querySelectorAll("a")].map((el) => ({
    href: el.getAttribute("href"),
    text: (el.textContent ?? "").trim().slice(0, 30),
  }));
  return { inputs, buttons, links };
});
fs.writeFileSync(`${outDir}/${tag}-00-dom.json`, JSON.stringify(dom, null, 2));

const pluginsLink = page.locator('a[href*="plugins"]').first();
if (await pluginsLink.count()) {
  await pluginsLink.click().catch(() => {});
  await page.waitForTimeout(7000);
}
const allTab = page.locator('button:has-text("All"), [role="tab"]:has-text("All")').first();
if (await allTab.count()) {
  await allTab.click().catch(() => {});
  await page.waitForTimeout(3000);
}

const search = page.locator('input[type="search"]').first();
await search.waitFor({ state: "visible", timeout: 60000 });
await search.fill("fixture");
await page.waitForTimeout(6000);

fs.writeFileSync(`${outDir}/${tag}-03-search.txt`, await page.evaluate(() => document.body.innerText));
await page.screenshot({ path: `${outDir}/${tag}-03-search.png` });

const card = page.locator("text=Fixture Missing Plugin").first();
const cardCount = await card.count();
notes.push(`fixture card count: ${cardCount}`);

if (cardCount > 0) {
  await card.scrollIntoViewIfNeeded().catch(() => {});
  const install = page
    .locator('button:has-text("Install"), button[aria-label*="Install"], [data-testid*="install"]')
    .first();
  const installCount = await install.count();
  notes.push(`install button count: ${installCount}`);
  if (installCount > 0) {
    await install.click();
    await page.waitForTimeout(12000);
  }
}

fs.writeFileSync(
  `${outDir}/${tag}-04-failure.txt`,
  await page.evaluate(() => document.body.innerText),
);
await page.screenshot({ path: `${outDir}/${tag}-04-failure.png` });

const summary = page.locator("summary:has-text('Details'), summary").first();
if (await summary.count()) {
  await summary.click().catch(() => {});
  await page.waitForTimeout(3000);
}
fs.writeFileSync(
  `${outDir}/${tag}-05-expanded.txt`,
  await page.evaluate(() => document.body.innerText),
);
await page.screenshot({ path: `${outDir}/${tag}-05-expanded.png` });

// Focus the failure popover itself so the message is legible on its own.
const failureBlock = page
  .locator(".plugin-install-progress__failure, .plugin-install-progress")
  .last();
const box = await failureBlock.boundingBox().catch(() => null);
notes.push(`failure block box: ${box ? JSON.stringify(box) : "none"}`);
if (box) {
  const clip = {
    x: Math.max(0, box.x - 60),
    y: Math.max(0, box.y - 90),
    width: Math.min(1400 - Math.max(0, box.x - 60), box.width + 120),
    height: Math.min(1000 - Math.max(0, box.y - 90), box.height + 150),
  };
  await page.screenshot({ path: `${outDir}/${tag}-06-popover.png`, clip });
}

fs.writeFileSync(`${outDir}/${tag}-00-notes.txt`, notes.join("\n"));
await browser.close();
console.log(`captured ${tag} to ${outDir}`);
