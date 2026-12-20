import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";

test("backup retention keeps the newest 30 and the latest of each recent month, and only bins the rest", () => {
  const names: string[] = [];
  for (let n = 0; n < 200; n++) names.push(`Inv backup ${new Date(Date.UTC(2026, 11, 19) - n * 86400000).toISOString().slice(0, 10)} 0200`);
  const binned: string[] = [];
  const files = names.map((name) => ({ getName: () => name, setTrashed: () => binned.push(name) }));
  const folder = { getFiles: () => { let i = 0; return { hasNext: () => i < files.length, next: () => files[i++] }; } };
  const context: any = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL("../docs/backup.gs", import.meta.url), "utf8"), context);
  context.prune_(folder, "Inv");
  const kept = names.filter((n) => !binned.includes(n));
  assert.equal(kept.length, 35);
  assert.ok(kept.includes("Inv backup 2026-12-19 0200") && kept.includes("Inv backup 2026-10-31 0200"));
  assert.ok(!kept.includes("Inv backup 2026-10-30 0200"));
});
