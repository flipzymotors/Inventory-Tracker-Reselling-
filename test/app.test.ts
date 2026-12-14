import { test } from "node:test";
import assert from "node:assert/strict";
import { client, TABS } from "../docs/logic.js";

// A stand-in for Google that keeps rows in memory.
function fake(environment = "TEST") {
  const data: Record<string, unknown[][]> = {
    Inventory: [TABS.Inventory], Transactions: [TABS.Transactions],
    Settings: [TABS.Settings, ["environment", environment]], Sales: [TABS.Sales], Lots: [TABS.Lots],
  };
  const names = Object.keys(data);
  const state = { data, writes: 0, loseReply: false };
  const fetcher = async (url: string, options: { body?: string }) => {
    let reply: unknown = { sheets: names.map((title, sheetId) => ({ properties: { title, sheetId } })) };
    const tab = /values\/(\w+)/.exec(url)?.[1];
    if (tab) reply = { values: data[tab] };
    if (url.endsWith(":batchUpdate")) {
      state.writes++;
      const value = (c: any) => Object.values(c.userEnteredValue)[0];
      for (const { appendCells: a, updateCells: u } of JSON.parse(options.body!).requests) {
        if (a) data[names[a.sheetId]!]!.push(a.rows[0].values.map(value));
        if (u) data[names[u.start.sheetId]!]![u.start.rowIndex]![u.start.columnIndex] = value(u.rows[0].values[0]);
      }
      if (state.loseReply) { state.loseReply = false; throw new Error("network dropped"); }
    }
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

const sale = { itemId: "a1", etransfer: 30000, cash: 5000, fees: 1000, shipping: 0, costsFrom: "cash", date: "2026-12-14", platform: "" };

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
