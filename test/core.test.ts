import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMoney, sum } from "../src/core/money.ts";
import { allocateEqual, allocateWeighted, checkManual } from "../src/core/allocation.ts";
import { balances, saleResult, transfer } from "../src/core/finance.ts";

test("parses amounts into cents and rejects junk", () => {
  assert.equal(parseMoney("$1,234.5"), 123450);
  for (const bad of ["", "-5", "1.234", "20 (delivery)"]) assert.throws(() => parseMoney(bad));
});

test("equal and weighted splits reconcile to the cent", () => {
  assert.deepEqual(allocateEqual(200000, 10), new Array(10).fill(20000));
  assert.deepEqual(allocateEqual(100, 3), [34, 33, 33]);
  assert.deepEqual(allocateWeighted(1000, [3, 1, 0]), [750, 250, 0]);
  assert.equal(sum(allocateWeighted(99999, [7, 11, 13])), 99999);
  assert.throws(() => allocateWeighted(100, [0, 0]));
  assert.throws(() => allocateEqual(100, 0));
});

test("manual split must match the lot total", () => {
  assert.deepEqual(checkManual(500, [200, 300]), [200, 300]);
  assert.throws(() => checkManual(500, [200, 299]), /off by 1 cents/);
});

const sale = {
  price: 35000, etransfer: 20000, cash: 5000, depositApplied: 5000, tradeInValue: 5000,
  fees: 1000, shipping: 0, otherCosts: 0,
};
const costs = { acquisition: 20000, repairs: 4000, expenses: 0 };

test("sale profit matches the worked example", () => {
  assert.deepEqual(saleResult(sale, costs), {
    revenue: 35000, cogs: 20000, grossProfit: 15000, netProfit: 10000,
  });
  assert.throws(() => saleResult({ ...sale, cash: 0 }, costs), /Payments total/);
});

test("transfers move money without creating it", () => {
  const all = [{ id: "open", account: "bank" as const, amount: 10000 }, ...transfer("t1", "bank", "cash", 2500)];
  assert.deepEqual(balances(all), { bank: 7500, cash: 2500, total: 10000 });
  assert.throws(() => balances([...all, all[0]!]), /Duplicate/);
});
