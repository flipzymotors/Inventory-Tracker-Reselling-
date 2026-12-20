import { test } from "node:test";
import assert from "node:assert/strict";
import { client, TABS, periodRange, report, parseRules, suggest, DEFAULT_RULES } from "../docs/logic.js";
import { bucketize } from "../docs/charts.js";

// A stand-in for Google that keeps rows in memory.
function fake(environment = "TEST", omit: string[] = []) {
  const data: Record<string, unknown[][]> = {
    Inventory: [TABS.Inventory], Transactions: [TABS.Transactions],
    Settings: [TABS.Settings, ["environment", environment]], Sales: [TABS.Sales], Lots: [TABS.Lots], LaptopDetails: [TABS.LaptopDetails], CarDetails: [TABS.CarDetails], History: [TABS.History], Loans: [TABS.Loans], Deposits: [TABS.Deposits], Refunds: [TABS.Refunds], "Backup Log": [TABS["Backup Log"]], Reconciliations: [TABS.Reconciliations], Photos: [TABS.Photos], Repairs: [TABS.Repairs], Expenses: [TABS.Expenses],
  };
  for (const tab of omit) delete data[tab];
  const names = Object.keys(data);
  const state = { data, writes: 0, loseReply: false, copies: 0, corrupt: false };
  const fetcher = async (url: string, options: { body?: string }) => {
    let reply: unknown = { sheets: names.map((title, sheetId) => ({ properties: { title, sheetId } })) };
    const tab = /values\/([\w%]+)/.exec(url)?.[1];
    if (tab) reply = { values: data[decodeURIComponent(tab)] };
    if (url.includes("values:batchGet")) reply = { valueRanges: [...url.matchAll(/ranges=([^&]+)/g)].map((m) => ({ values: url.includes("/file1/") && state.corrupt ? [] : data[decodeURIComponent(m[1]!)] })) };
    if (url.endsWith("/copy")) state.copies++;
    if (url.endsWith(":batchUpdate")) {
      state.writes++;
      const value = (c: any) => Object.values(c.userEnteredValue)[0];
      for (const { appendCells: a, updateCells: u } of JSON.parse(options.body!).requests) {
        if (a) data[names[a.sheetId]!]!.push(a.rows[0].values.map(value));
        if (u && names[u.start.sheetId]) data[names[u.start.sheetId]!]![u.start.rowIndex]![u.start.columnIndex] = value(u.rows[0].values[0]);
      }
      if (state.loseReply) { state.loseReply = false; throw new Error("network dropped"); }
    }
    if (url.includes("/drive/v3/files")) reply = { files: [{ id: "folder" }], id: "file1" };
    return { ok: true, status: 200, json: async () => reply };
  };
  return { state, api: client("token", fetcher) };
}
const item = { id: "a1", category: "Laptop", title: "Test laptop", cents: 25050, date: "2026-12-13", paidFrom: "cash", notes: "" };

test("a retry after a lost reply does not duplicate the item", async () => {
  const { state, api } = fake();
  state.loseReply = true;
  await assert.rejects(api.addItem("s", item), /network/);
  assert.equal(await api.addItem("s", item), "already saved");
  assert.equal(state.writes, 1);
  assert.equal(state.data.Inventory!.length, 2);
  assert.equal(state.data.Transactions![1]![3], -250.5);
});

test("existing stock does not touch bank or cash", async () => {
  const { state, api } = fake();
  await api.addItem("s", { ...item, paidFrom: "owned" });
  assert.equal(state.data.Transactions!.length, 1);
});

test("refuses to write to a sheet that is not TEST", async () => {
  const { state, api } = fake("PRODUCTION");
  await assert.rejects(api.addItem("s", item), /not a TEST sheet/);
  assert.equal(state.writes, 0);
});

const sale = { id: "sale1", itemId: "a1", etransfer: 30000, cash: 5000, fees: 1000, shipping: 0, costsFrom: "cash", date: "2026-12-14", platform: "" };

test("a split sale updates profit and balances, and cannot be saved twice", async () => {
  const { state, api } = fake();
  await api.setOpening("s", 100000, 50000, "2026-12-01");
  await api.addItem("s", item);
  state.loseReply = true;
  await assert.rejects(api.sell("s", sale), /network/);
  assert.equal(await api.sell("s", sale), "already saved");
  const data = await api.load("s");
  assert.equal(data.profit, 8950);
  assert.equal(data.bank, 130000);
  assert.equal(data.cash, 28950);
  assert.equal(data.items[0]!.status, "Sold");
  assert.equal(data.sales.length, 1);
});

test("a sale dated before the purchase is refused", async () => {
  const { state, api } = fake();
  await api.addItem("s", item);
  await assert.rejects(api.sell("s", { ...sale, date: "2026-01-01" }), /before/);
  assert.equal(state.writes, 1);
});

test("a bulk purchase reconciles and is saved once", async () => {
  const { state, api } = fake();
  const lot = { id: "L1", price: 10000, extra: 0, date: "2026-12-01", supplier: "Test", category: "Laptop", paidFrom: "bank", method: "equal", lines: "A\nB\nC" };
  await api.buyLot("s", lot);
  assert.equal(await api.buyLot("s", lot), "already saved");
  const data = await api.load("s");
  assert.deepEqual(data.items.map((i: any) => i.cost), [33.34, 33.33, 33.33]);
  assert.equal(data.bank, -10000);
  await assert.rejects(api.buyLot("s", { ...lot, id: "L2", method: "manual", lines: "A | 50" }), /add up/);
  assert.equal(state.writes, 1);
});

test("repairs lower profit, and undo restores stock and balances", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  const repair = { id: "r1", kind: "repair", itemId: "a1", cents: 4000, date: "2026-12-14", paidFrom: "cash", description: "Screen" };
  await api.addCost("s", repair);
  assert.equal(await api.addCost("s", repair), "already saved");
  assert.equal((await api.load("s")).profit, 0);
  await api.sell("s", sale);
  assert.equal((await api.load("s")).profit, 4950);
  const saleId = (await api.load("s")).sales[0]!.sale_id as string;
  await api.undo("s", "sale", saleId, "2026-12-14");
  assert.equal(await api.undo("s", "sale", saleId, "2026-12-14"), "already saved");
  let data = await api.load("s");
  assert.deepEqual([data.profit, data.bank, data.cash, data.items[0]!.status], [0, 0, -29050, "In Stock"]);
  await assert.rejects(api.undo("s", "item", "a1", "2026-12-14"), /no repairs/);
  await api.sell("s", { ...sale, id: "sale2" });
  assert.equal((await api.load("s")).sales.length, 1);
  await api.undo("s", "repair", "r1", "2026-12-14");
  data = await api.load("s");
  assert.equal(data.profit, 8950);
});

test("edits save specs and history once, and reject a stale screen", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  const edit = { eventId: "e1", itemId: "a1", version: 0, title: "Renamed", notes: "", listPrice: 40000, specs: { cpu: "i5" } };
  await api.saveDetails("s", edit);
  assert.equal(await api.saveDetails("s", edit), "already saved");
  const page = await api.itemPage("s", "a1");
  assert.deepEqual([page.item!.title, page.item!.list_price, page.item!.original_list_price, page.specs.cpu, page.history.length], ["Renamed", 400, 400, "i5", 1]);
  await assert.rejects(api.saveDetails("s", { ...edit, eventId: "e2" }), /another screen/);
});

test("photos are recorded once and removal keeps the row", async () => {
  const { state, api } = fake();
  await api.addItem("s", item);
  await api.addPhoto("s", "a1", "p1", new Blob(["x"]));
  assert.equal(await api.addPhoto("s", "a1", "p1", new Blob(["x"])), "already saved");
  await api.removePhoto("s", "p1");
  assert.equal((await api.itemPage("s", "a1")).photos.length, 0);
  assert.equal(state.data.Photos!.length, 2);
});

test("transfers, loans, personal money and checks move balances but not sales profit", async () => {
  const { api } = fake();
  await api.personal("s", { id: "p1", direction: "in", account: "bank", cents: 100000, date: "2026-12-01" });
  await api.transfer("s", { id: "t1", from: "bank", cents: 20000, date: "2026-12-02" });
  assert.equal(await api.transfer("s", { id: "t1", from: "bank", cents: 20000, date: "2026-12-02" }), "already saved");
  await api.loan("s", { id: "l1", loanId: "L", lender: "Sam", kind: "borrow", principal: 50000, interest: 0, account: "bank", date: "2026-12-03" });
  await api.loan("s", { id: "l2", loanId: "L", lender: "Sam", kind: "repay", principal: 20000, interest: 1000, account: "bank", date: "2026-12-04" });
  await assert.rejects(api.loan("s", { id: "l3", loanId: "L", lender: "Sam", kind: "repay", principal: 40000, interest: 0, account: "bank", date: "2026-12-05" }), /still owed/);
  let data = await api.load("s");
  assert.deepEqual([data.bank, data.cash, data.owedTotal, data.profit], [109000, 20000, 30000, -1000]);
  await api.reconcile("s", { id: "c1", account: "cash", actual: 19000, date: "2026-12-06" });
  assert.equal((await api.load("s")).cash, 19000);
  await api.undo("s", "transfer", "t1", "2026-12-07");
  assert.equal(await api.undo("s", "transfer", "t1", "2026-12-07"), "already saved");
  await api.undo("s", "loan", "l2", "2026-12-07");
  data = await api.load("s");
  assert.deepEqual([data.bank, data.cash, data.owedTotal, data.profit], [150000, -1000, 50000, 0]);
});

test("a deposit holds the item, then applies to a sale with a trade-in", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  await api.deposit("s", { id: "d1", action: "received", itemId: "a1", cents: 5000, account: "bank", buyer: "Sam", date: "2026-12-10" });
  let data = await api.load("s");
  assert.deepEqual([data.items[0]!.status, data.heldTotal, data.bank], ["Reserved", 5000, 5000]);
  const base = { id: "sx", itemId: "a1", etransfer: 20000, cash: 0, fees: 0, shipping: 0, costsFrom: "bank", date: "2026-12-14", platform: "", tradeIn: { title: "Old phone", category: "Phone", cents: 10000 } };
  await assert.rejects(api.sell("s", { ...base, depositApplied: false }), /deposit on hold/);
  await api.sell("s", { ...base, depositApplied: true });
  data = await api.load("s");
  assert.deepEqual([data.profit, data.bank, data.heldTotal, data.items.length, data.items[1]!.cost], [9950, 25000, 0, 2, 100]);
  await assert.rejects(api.refund("s", { id: "r0", saleId: "sx", cents: 30000, account: "bank", returned: false, date: "2026-12-15" }), /At most/);
  await api.undo("s", "sale", "sx", "2026-12-15");
  data = await api.load("s");
  assert.deepEqual([data.profit, data.bank, data.heldTotal, data.items.map((i: any) => i.status)], [0, 5000, 5000, ["Reserved"]]);
});

test("a full refund with a return restores stock and allows a resale", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  const base = { itemId: "a1", cash: 0, fees: 0, shipping: 0, costsFrom: "bank", date: "2026-12-14", platform: "", depositApplied: false, tradeIn: null };
  await api.sell("s", { ...base, id: "s1", etransfer: 40000 });
  const refund = { id: "r1", saleId: "s1", cents: 40000, account: "bank", returned: true, date: "2026-12-15" };
  await api.refund("s", refund);
  assert.equal(await api.refund("s", refund), "already saved");
  let data = await api.load("s");
  assert.deepEqual([data.profit, data.bank, data.items[0]!.status], [0, 0, "In Stock"]);
  await api.sell("s", { ...base, id: "s2", etransfer: 30000 });
  assert.equal((await api.load("s")).profit, 4950);
  await api.deposit("s", { id: "d9", action: "received", itemId: "a1", cents: 100, account: "bank", date: "2026-12-16" }).catch(() => {});
  assert.equal((await api.load("s")).heldTotal, 0);
});

test("parting out moves the donor's whole cost onto its parts and can be undone", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  await api.addCost("s", { id: "r1", kind: "repair", itemId: "a1", cents: 4000, date: "2026-12-11", paidFrom: "cash", description: "Fan" });
  const parts = { id: "po1", itemId: "a1", lines: "RAM | 1\nSSD | 3", method: "weighted", writeOff: 5050, date: "2026-12-12" };
  await api.partOut("s", parts);
  assert.equal(await api.partOut("s", parts), "already saved");
  let data = await api.load("s");
  assert.deepEqual(data.items.map((i: any) => [i.status, i.cost]), [["Parted out", 250.5], ["In Stock", 60], ["In Stock", 180]]);
  assert.equal(data.profit, -5050);
  await api.undo("s", "salvage", "po1", "2026-12-13");
  assert.equal(await api.undo("s", "salvage", "po1", "2026-12-13"), "already saved");
  data = await api.load("s");
  assert.deepEqual([data.items.map((i: any) => i.status), data.profit], [["In Stock"], 0]);
});

test("a part can be sold or installed, and an installed part lowers that item's profit", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  await api.addItem("s", { ...item, id: "b1", title: "Other", cents: 10000 });
  await api.partOut("s", { id: "po2", itemId: "a1", lines: "RAM\nSSD", method: "equal", writeOff: 0, date: "2026-12-12" });
  await api.sell("s", { id: "ps", itemId: "po2-p1", etransfer: 10000, cash: 0, fees: 0, shipping: 0, costsFrom: "bank", date: "2026-12-14", platform: "", depositApplied: false, tradeIn: null });
  await api.install("s", { id: "i1", partId: "po2-p2", targetId: "b1", date: "2026-12-14" });
  let data = await api.load("s");
  assert.deepEqual([data.items.find((i: any) => i.item_id === "po2-p2").status, data.costs.find((c: any) => c.item_id === "b1").amount, data.profit], ["Installed", 125.25, -2525]);
  await assert.rejects(api.undo("s", "salvage", "po2", "2026-12-15"), /already sold or installed/);
  await api.undo("s", "install", "i1", "2026-12-15");
  data = await api.load("s");
  assert.deepEqual([data.items.find((i: any) => i.item_id === "po2-p2").status, data.costs.length], ["In Stock", 0]);
});

test("report totals match the running profit and respect the period", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  await api.addCost("s", { id: "r1", kind: "repair", itemId: "a1", cents: 4000, date: "2026-12-11", paidFrom: "cash", description: "Fan" });
  await api.sell("s", { id: "s1", itemId: "a1", etransfer: 30000, cash: 5000, fees: 1000, shipping: 0, costsFrom: "cash", date: "2026-12-14", platform: "", depositApplied: false, tradeIn: null });
  await api.loan("s", { id: "l1", loanId: "L", lender: "Sam", kind: "borrow", principal: 50000, interest: 0, account: "bank", date: "2026-12-12" });
  await api.loan("s", { id: "l2", loanId: "L", lender: "Sam", kind: "repay", principal: 10000, interest: 500, account: "bank", date: "2026-12-15" });
  await api.refund("s", { id: "f1", saleId: "s1", cents: 2000, account: "bank", returned: false, date: "2026-12-16" });
  await api.addCost("s", { id: "e1", kind: "expense", itemId: "", cents: 1500, date: "2026-12-17", paidFrom: "cash", description: "Tape", category: "Supplies" });
  const data = await api.load("s");
  const all = report(data, [null, null]).totals;
  assert.deepEqual([all.profit, data.profit], [950, 950]);
  assert.deepEqual([all.revenue, all.cogs, all.etransfer, all.cash, all.soldCount, all.avgDays], [33000, 25050, 30000, 5000, 1, 1]);
  const later = report(data, periodRange("custom", "2026-12-19", "2026-12-15", "2026-12-31")).totals;
  assert.deepEqual([later.revenue, later.profit, later.soldCount], [-2000, -4000, 0]);
  assert.equal(report(data, periodRange("today", "2026-12-14")).totals.revenue, 35000);
  assert.equal(periodRange("lastMonth", "2026-01-15")[0], periodRange("custom", "", "2025-12-01")[0]);
  assert.equal(bucketize(report(data, [null, null]).events, [null, null]).labels.join(), "2026-12");
});

test("rules are checked, and suggestions follow them and warn about losses", () => {
  assert.throws(() => parseRules("5 | reduce | 5"), /day 0/);
  assert.throws(() => parseRules("0 | reduce | 120"), /between 0 and 100/);
  assert.throws(() => parseRules("0 | sometimes"), /Cannot read/);
  const set = parseRules(DEFAULT_RULES);
  const item = { acquired_date: 100, listed_date: 100, list_price: 400, original_list_price: 400 };
  const at = (day: number, extra = {}) => suggest(item, { invested: 30000, today: 100 + day, set, ...extra });
  assert.equal(at(3).state, "ok");
  assert.equal(at(10).state, "review");
  const cut = at(20);
  assert.deepEqual([cut.state, cut.suggested, cut.drop, cut.profitAfter, cut.loss], ["reduce", 38000, 2000, 8000, false]);
  assert.equal(at(20, { invested: 39500 }).loss, true);
  assert.equal(at(20, { lastChange: 117 }).state, "wait");
  assert.equal(at(70).flag, true);
  assert.equal(suggest({ ...item, list_price: "" }, { invested: 1, today: 130, set }).state, "unlisted");
});

test("an approved price change is saved once, remembered, and rules persist", async () => {
  const { api } = fake();
  await api.addItem("s", item);
  const change = (eventId: string, version: number, cents: number) => ({ eventId, itemId: "a1", version, cents, reason: "test" });
  await api.setPrice("s", change("p1", 0, 40000), new Date("2026-12-14T12:00:00Z"));
  assert.equal(await api.setPrice("s", change("p1", 0, 40000)), "already saved");
  await assert.rejects(api.setPrice("s", change("p2", 0, 38000)), /another screen/);
  await api.setPrice("s", change("p3", 1, 38000), new Date("2026-12-30T12:00:00Z"));
  let data = await api.load("s");
  const row = data.items[0]!;
  assert.deepEqual([row.list_price, row.original_list_price, row.version], [380, 400, 2]);
  assert.deepEqual(data.history.filter((h: any) => h.action === "Price updated").map((h: any) => JSON.parse(h.before).list_price), ["", 400]);
  assert.equal(data.rulesText, DEFAULT_RULES);
  await assert.rejects(api.saveRules("s", { eventId: "r1", text: "nonsense" }), /Cannot read/);
  await api.saveRules("s", { eventId: "r1", text: "0 | none\n10 | reduce | 8" });
  await api.saveRules("s", { eventId: "r2", text: "0 | review" });
  data = await api.load("s");
  assert.equal(data.rulesText, "0 | review");
});

test("an update that changes the sheet makes a checked backup first", async () => {
  const { state, api } = fake("TEST", ["Backup Log"]);
  assert.deepEqual(await api.upgradePlan("s"), ["new tab Backup Log"]);
  await api.upgrade("s");
  assert.deepEqual([state.copies, state.writes], [1, 1]);
  const same = fake();
  assert.deepEqual(await same.api.upgradePlan("s"), []);
  await same.api.upgrade("s");
  assert.equal(same.state.copies, 0);
  const bad = fake("TEST", ["Backup Log"]);
  bad.state.corrupt = true;
  await assert.rejects(bad.api.upgrade("s"), /did not match/);
  assert.equal(bad.state.writes, 0);
});

test("the latest backup result is reported", async () => {
  const { state, api } = fake();
  assert.equal((await api.load("s")).backup, null);
  state.data["Backup Log"]!.push(["2026-12-20T02:00:00.000Z", "OK", "copy", "12 tabs checked"]);
  assert.deepEqual((await api.load("s")).backup, { when: "2026-12-20T02:00:00.000Z", status: "OK" });
});
