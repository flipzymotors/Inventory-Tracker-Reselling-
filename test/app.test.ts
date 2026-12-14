import { test } from "node:test";
import assert from "node:assert/strict";
import { client, TABS } from "../docs/logic.js";

// A stand-in for Google that keeps rows in memory.
function fake(environment = "TEST") {
  const data: Record<string, unknown[][]> = {
    Inventory: [TABS.Inventory], Transactions: [TABS.Transactions],
    Settings: [TABS.Settings, ["environment", environment]],
  };
  const names = Object.keys(data);
  const state = { data, writes: 0, loseReply: false };
  const fetcher = async (url: string, options: { body?: string }) => {
    let reply: unknown = { sheets: names.map((title, sheetId) => ({ properties: { title, sheetId } })) };
    const tab = /values\/(\w+)/.exec(url)?.[1];
    if (tab) reply = { values: data[tab] };
    if (url.endsWith(":batchUpdate")) {
      state.writes++;
      for (const { appendCells: a } of JSON.parse(options.body!).requests) {
        data[names[a.sheetId]!]!.push(a.rows[0].values.map((c: any) => Object.values(c.userEnteredValue)[0]));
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
