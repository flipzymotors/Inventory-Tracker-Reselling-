export const TITLE = "Inventory TEST (app)";
export const TABS = {
  Inventory: ["item_id", "category", "title", "status", "source", "acquired_date", "cost", "notes", "created_at", "lot_id", "list_price", "original_list_price", "listed_date", "version", "parent_item_id"],
  Transactions: ["txn_id", "date", "account", "signed_amount", "type", "source_id"],
  Settings: ["key", "value"],
  LaptopDetails: ["item_id", "brand", "model", "cpu", "ram", "storage", "gpu", "screen", "serial", "battery_health", "condition", "cosmetic", "accessories"],
  CarDetails: ["item_id", "year", "make", "model", "mileage_km", "vin", "condition"],
  Loans: ["entry_id", "loan_id", "date", "lender", "kind", "principal", "interest", "account", "reverses_id"],
  Deposits: ["entry_id", "deposit_id", "item_id", "date", "action", "amount", "account", "buyer", "sale_id", "reverses_id"],
  Refunds: ["refund_id", "sale_id", "item_id", "date", "amount", "account", "item_returned", "cogs_recovered", "reverses_id"],
  Reconciliations: ["rec_id", "date", "account", "actual_balance", "calculated_balance", "difference"],
  "Backup Log": ["timestamp", "status", "copy", "details"],
  History: ["event_id", "timestamp", "item_id", "action", "before", "after"],
  Photos: ["photo_id", "item_id", "file_id", "removed_at"],
  Sales: ["sale_id", "item_id", "date", "sale_price", "etransfer", "cash", "fees", "shipping", "cogs", "net_profit", "platform", "reverses_id", "deposit_applied", "trade_in_value", "trade_in_item_id"],
  Repairs: ["repair_id", "item_id", "date", "description", "cost", "reverses_id"],
  Expenses: ["expense_id", "item_id", "date", "category", "description", "amount", "reverses_id"],
  Lots: ["lot_id", "date", "supplier", "item_count", "purchase_price", "extra_costs", "total_cost", "method", "paid_from"],
};
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const cell = (v) => ({ userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v) } });
const format = (c, type, pattern) => ({ ...c, userEnteredFormat: { numberFormat: { type, pattern } } });

export function parseMoney(text) {
  const m = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec(String(text).trim().replace(/,/g, ""));
  if (!m) throw new Error("Enter the cost as a number, such as 250 or 250.50.");
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}
export const dateSerial = (iso) => (Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86400000;

export function parseLines(text) {
  const items = String(text).split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const [title, amount] = line.split("|").map((p) => p.trim());
    return { title, amount };
  });
  if (!items.length) throw new Error("List at least one item, one per line.");
  return items;
}
export function allocate(total, items, method) {
  const values = method === "equal" ? items.map(() => 1) : items.map((i) => parseMoney(i.amount ?? ""));
  const sum = values.reduce((a, b) => a + b, 0);
  if (method === "manual") {
    if (sum !== total) throw new Error(`Item costs add up to $${(sum / 100).toFixed(2)}, but the lot total is $${(total / 100).toFixed(2)}.`);
    return values;
  }
  if (!sum) throw new Error("At least one weight must be above zero.");
  const out = values.map((v) => Math.floor((total * v) / sum));
  const order = values.map((v, i) => [(total * v) % sum, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const left = total - out.reduce((a, b) => a + b, 0);
  for (let n = 0; n < left; n++) out[order[n][1]]++;
  return out;
}

const live = (list, key) => list.filter((r) => !r.reverses_id && !list.some((x) => x.reverses_id === r[key]));

const openDeposits = (list) => {
  const events = live(list, "entry_id");
  return events.filter((d) => d.action === "received" && !events.some((x) => x.deposit_id === d.deposit_id && x.action !== "received"));
};

export const DEFAULT_RULES = "wait | 7\n0 | none\n8 | review\n15 | reduce | 5\n31 | reduce | 10\n61 | reduce | 15 | flag";

// One rule per line: "days | none", "days | review" or "days | reduce | percent" (add "| flag" to mark it).
// "wait | days" sets the pause between price changes.
export function parseRules(text) {
  const rules = [];
  let wait = 7;
  for (const line of String(text).split("\n").map((l) => l.trim()).filter(Boolean)) {
    const p = line.split("|").map((x) => x.trim());
    if (p[0].toLowerCase() === "wait") {
      wait = Number(p[1]);
      if (!Number.isInteger(wait) || wait < 0) throw new Error("Wait must be a whole number of days.");
      continue;
    }
    const from = Number(p[0]), action = p[1];
    if (!Number.isInteger(from) || from < 0 || !["none", "review", "reduce"].includes(action))
      throw new Error(`Cannot read this rule: "${line}". Use: days | none, review, or reduce | percent`);
    const pct = action === "reduce" ? Number(p[2]) : 0;
    if (action === "reduce" && !(pct > 0 && pct < 100)) throw new Error(`The percentage must be between 0 and 100: "${line}"`);
    rules.push({ from, action, pct, flag: p.includes("flag") });
  }
  if (!rules.length) throw new Error("Add at least one rule.");
  rules.sort((a, b) => a.from - b.from);
  if (rules[0].from !== 0) throw new Error("The first rule must start at day 0.");
  return { rules, wait };
}

// A rule-based suggestion, not a market value. Amounts are cents; days are date serials.
export function suggest(item, { invested, previous = [], lastChange = null, today, set }) {
  const held = today - item.acquired_date;
  const asking = item.list_price === "" || item.list_price == null ? null : Math.round(item.list_price * 100);
  if (asking === null) return { state: "unlisted", held, invested, reason: "No asking price yet, so there is nothing to reduce." };
  const listed = today - (item.listed_date || item.acquired_date);
  const rule = [...set.rules].reverse().find((r) => listed >= r.from);
  const base = { held, listed, asking, original: Math.round((item.original_list_price || item.list_price) * 100), previous, invested,
    profitNow: asking - invested, flag: rule.flag };
  if (rule.action === "none") return { ...base, state: "ok", reason: `Listed ${listed} days. No change needed yet.` };
  if (rule.action === "review") return { ...base, state: "review", reason: `Listed ${listed} days. Time to review the price.` };
  if (lastChange !== null && today - lastChange < set.wait)
    return { ...base, state: "wait", reason: `Listed ${listed} days, but the price changed ${today - lastChange} days ago. Waiting ${set.wait} days between changes.` };
  const suggested = Math.round((asking * (1 - rule.pct / 100)) / 100) * 100;
  if (suggested >= asking) return { ...base, state: "ok", reason: `Listed ${listed} days. The price is too low to reduce further.` };
  return { ...base, state: "reduce", suggested, drop: asking - suggested, pct: rule.pct, profitAfter: suggested - invested,
    loss: suggested < invested, reason: `Listed ${listed} days, so your rule suggests ${rule.pct}% off.` };
}

const SERIAL = (y, m, d) => Date.UTC(y, m, d) / 86400000 + 25569;
export function periodRange(kind, todayIso, from, to) {
  const [y, m, d] = todayIso.split("-").map(Number), t = SERIAL(y, m - 1, d);
  return ({ today: [t, t], week: [t - 6, t], month30: [t - 29, t], month: [SERIAL(y, m - 1, 1), t],
    lastMonth: [SERIAL(y, m - 2, 1), SERIAL(y, m - 1, 1) - 1], year: [SERIAL(y, 0, 1), t], all: [null, null],
    custom: [from ? dateSerial(from) : null, to ? dateSerial(to) : null] })[kind];
}

// Turns records into dated events, then totals the ones inside the period.
// Sale costs count on the sale date, so history is not rewritten by later changes.
export function report(data, [from, to]) {
  const c = (v) => Math.round(Number(v || 0) * 100);
  const inside = (d) => (from === null || d >= from) && (to === null || d <= to);
  const itemOf = (id) => data.items.find((i) => i.item_id === id);
  const events = [];
  const push = (e) => inside(e.date) && events.push({ revenue: 0, cogs: 0, expense: 0, profit: 0, bought: 0, category: "General", ...e });
  const soldAt = new Map(data.sales.map((s) => [s.item_id, s.date]));
  for (const s of data.sales) {
    const fees = c(s.fees) + c(s.shipping);
    push({ date: s.date, category: itemOf(s.item_id)?.category ?? "General", revenue: c(s.sale_price), cogs: c(s.cogs), expense: fees, profit: c(s.sale_price) - c(s.cogs) - fees, sale: s });
  }
  for (const k of data.costs) {
    if (k.item_id && !soldAt.has(k.item_id)) continue; // costs on unsold items stay in stock value
    push({ date: k.item_id ? Math.max(k.date, soldAt.get(k.item_id)) : k.date, category: itemOf(k.item_id)?.category ?? "General", expense: c(k.amount), profit: -c(k.amount), forSale: !!k.item_id });
  }
  for (const r of data.refunds) push({ date: r.date, category: itemOf(r.item_id)?.category ?? "General", revenue: -c(r.amount), cogs: -c(r.cogs_recovered), profit: c(r.cogs_recovered) - c(r.amount) });
  for (const l of data.repayments) push({ date: l.date, expense: c(l.interest), profit: -c(l.interest) });
  for (const d of data.forfeited) push({ date: d.date, profit: c(d.amount) });
  for (const i of data.items) if (!["salvage", "opening"].includes(i.source)) push({ date: i.acquired_date, category: i.category, bought: c(i.cost), noProfit: true });
  const sum = (key, list = events) => list.reduce((a, e) => a + e[key], 0);
  const sales = events.filter((e) => e.sale);
  const soldProfit = sum("profit", events.filter((e) => e.sale || e.forSale));
  const days = sales.map((e) => e.date - (itemOf(e.sale.item_id)?.acquired_date ?? e.date));
  const spend = (account) => -data.transactions.filter((t) => t.account === account && inside(t.date) && t.signed_amount < 0
    && ["purchase", "repair", "expense", "fees", "shipping"].includes(t.type)).reduce((a, t) => a + c(t.signed_amount), 0);
  const totals = {
    revenue: sum("revenue"), cogs: sum("cogs"), expense: sum("expense"), profit: sum("profit"), bought: sum("bought"),
    soldCount: sales.length, avgProfit: sales.length ? soldProfit / sales.length : 0, avgDays: days.length ? days.reduce((a, b) => a + b, 0) / days.length : 0,
    etransfer: sales.reduce((a, e) => a + c(e.sale.etransfer), 0), cash: sales.reduce((a, e) => a + c(e.sale.cash), 0),
    spentBank: spend("bank"), spentCash: spend("cash"),
  };
  totals.gross = totals.revenue - totals.cogs;
  return { totals, events };
}

export function client(token, fetcher = fetch) {
  async function call(url, body) {
    const res = await fetcher(url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (res.status === 401) throw new Error("Your Google session ended. Press Connect again.");
    if (!res.ok) throw new Error(`Google returned an error (${res.status}). ${await res.text()}`);
    return res.json();
  }
  async function rows(id, tab) {
    const data = await call(`${SHEETS}/${id}/values/${encodeURIComponent(tab)}?valueRenderOption=UNFORMATTED_VALUE`);
    const [head = [], ...body] = data.values ?? [];
    for (const name of TABS[tab]) if (!head.includes(name)) throw new Error(`The ${tab} tab is missing the ${name} column.`);
    return { head, list: body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))) };
  }
  async function assertTest(id) {
    const { list } = await rows(id, "Settings");
    if (list.find((r) => r.key === "environment")?.value !== "TEST") throw new Error("This is not a TEST sheet, so nothing was written.");
  }

  async function findOrCreate() {
    const q = encodeURIComponent(`name='${TITLE}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`);
    const { files } = await call(`https://www.googleapis.com/drive/v3/files?q=${q}`);
    if (files.length > 1) throw new Error(`More than one "${TITLE}" exists in Drive. Keep one and bin the rest.`);
    if (files.length === 1) return files[0].id;
    const sheets = Object.entries(TABS).map(([title, head], sheetId) => ({
      properties: { sheetId, title, gridProperties: { frozenRowCount: 1 } },
      basicFilter: { range: { sheetId } },
      bandedRanges: [{ range: { sheetId }, rowProperties: {
        headerColor: { red: 0.8, green: 0.87, blue: 0.85 },
        firstBandColor: { red: 1, green: 1, blue: 1 },
        secondBandColor: { red: 0.95, green: 0.97, blue: 0.96 } } }],
      data: [{ rowData: [head, ...(title === "Settings" ? [["environment", "TEST"], ["schema_version", 1]] : [])]
        .map((r) => ({ values: r.map(cell) })) }],
    }));
    return (await call(SHEETS, { properties: { title: TITLE }, sheets })).spreadsheetId;
  }

  async function addItem(id, item, now = new Date()) {
    await assertTest(id);
    const inventory = await rows(id, "Inventory");
    if (inventory.list.some((r) => r.item_id === item.id)) return "already saved";
    const ledger = await rows(id, "Transactions");
    const meta = await call(`${SHEETS}/${id}?fields=sheets.properties`);
    const append = (tab, head, record) => {
      const sheetId = meta.sheets.find((s) => s.properties.title === tab).properties.sheetId;
      const values = head.map((h) => {
        const c = cell(record[h] ?? "");
        if (h === "cost" || h === "signed_amount") return format(c, "CURRENCY", "$#,##0.00");
        return ["date", "acquired_date", "listed_date"].includes(h) && c.userEnteredValue.numberValue ? format(c, "DATE", "yyyy-mm-dd") : c;
      });
      return { appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue,userEnteredFormat.numberFormat" } };
    };
    const date = dateSerial(item.date);
    const requests = [append("Inventory", inventory.head, {
      item_id: item.id, category: item.category, title: item.title, status: "In Stock",
      source: item.paidFrom === "owned" ? "opening" : "single", acquired_date: date,
      cost: item.cents / 100, notes: item.notes, created_at: now.toISOString(),
    })];
    if (item.paidFrom !== "owned") requests.push(append("Transactions", ledger.head, {
      txn_id: `txn-${item.id}`, date, account: item.paidFrom, signed_amount: -item.cents / 100,
      type: "purchase", source_id: item.id,
    }));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests }); // all rows save together or none do
    const after = await rows(id, "Inventory");
    if (!after.list.some((r) => r.item_id === item.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }
  const sheetIds = async (id) => Object.fromEntries((await call(`${SHEETS}/${id}?fields=sheets.properties`))
    .sheets.map((s) => [s.properties.title, s.properties.sheetId]));
  const moneyColumns = ["signed_amount", "sale_price", "etransfer", "cash", "fees", "shipping", "cogs", "net_profit", "purchase_price", "extra_costs", "total_cost", "amount", "list_price", "original_list_price", "principal", "interest", "actual_balance", "calculated_balance", "difference", "deposit_applied", "trade_in_value", "cogs_recovered"];
  const row = (head, record) => ({ values: head.map((h) => {
    const c = cell(record[h] ?? "");
    if (moneyColumns.includes(h)) return format(c, "CURRENCY", "$#,##0.00");
    if (h === "cost") return format(c, "CURRENCY", "$#,##0.00");
    return ["date", "acquired_date", "listed_date"].includes(h) && c.userEnteredValue.numberValue ? format(c, "DATE", "yyyy-mm-dd") : c;
  }) });
  const append = (sheetId, head, record) =>
    ({ appendCells: { sheetId, rows: [row(head, record)], fields: "userEnteredValue,userEnteredFormat.numberFormat" } });

  // Adds missing tabs and columns to a TEST sheet. Existing rows are not touched.
  async function upgradeRequests(id) {
    const ids = await sheetIds(id);
    let next = Math.max(...Object.values(ids));
    const requests = [], notes = [];
    for (const [title, names] of Object.entries(TABS)) {
      let sheetId = ids[title], head = [];
      if (sheetId === undefined) {
        sheetId = ++next;
        notes.push(`new tab ${title}`);
        requests.push({ addSheet: { properties: { sheetId, title, gridProperties: { frozenRowCount: 1 } } } });
      } else head = (await call(`${SHEETS}/${id}/values/${encodeURIComponent(title)}!1:1`)).values?.[0] ?? [];
      const missing = names.filter((n) => !head.includes(n));
      if (missing.length && head.length) notes.push(`new columns in ${title}: ${missing.join(", ")}`);
      if (missing.length) requests.push({ updateCells: { start: { sheetId, rowIndex: 0, columnIndex: head.length },
        rows: [{ values: missing.map(cell) }], fields: "userEnteredValue" } });
    }
    return { requests, notes };
  }
  async function upgradePlan(id) {
    await assertTest(id);
    return (await upgradeRequests(id)).notes;
  }
  // A checked backup copy is made before any change to the sheet's structure.
  async function upgrade(id) {
    await assertTest(id);
    const { requests } = await upgradeRequests(id);
    if (!requests.length) return;
    await snapshot(id, "before update");
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
  }

  async function allValues(id) {
    const names = Object.keys(await sheetIds(id)).filter((n) => n !== "Backup Log");
    const query = names.map((n) => `ranges=${encodeURIComponent(n)}`).join("&");
    const data = await call(`${SHEETS}/${id}/values:batchGet?${query}&valueRenderOption=UNFORMATTED_VALUE`);
    return data.valueRanges.map((r, i) => [names[i], r.values ?? []]);
  }
  async function snapshot(id, label) {
    await assertTest(id);
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    const copy = await call(`${DRIVE}/${id}/copy`, { name: `${TITLE} - ${label} ${stamp}` });
    if (JSON.stringify(await allValues(id)) !== JSON.stringify(await allValues(copy.id)))
      throw new Error("The backup copy did not match your sheet, so nothing was changed.");
    return copy.id;
  }
  async function exportXlsx(id) {
    const type = encodeURIComponent("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const res = await fetcher(`${DRIVE}/${id}/export?mimeType=${type}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error("The download failed.");
    return res.blob();
  }
  async function backupStatus(id) {
    if (!("Backup Log" in (await sheetIds(id)))) return null;
    const last = (await rows(id, "Backup Log")).list.at(-1);
    return last ? { when: last.timestamp, status: last.status } : null;
  }


  // One lot, its items and its payment are saved in a single request.
  async function buyLot(id, lot, now = new Date()) {
    await assertTest(id);
    const lots = await rows(id, "Lots");
    if (lots.list.some((l) => l.lot_id === lot.id)) return "already saved";
    const items = parseLines(lot.lines);
    const total = lot.price + lot.extra;
    const costs = allocate(total, items, lot.method);
    const inventory = await rows(id, "Inventory");
    const ledger = await rows(id, "Transactions");
    const ids = await sheetIds(id);
    const date = dateSerial(lot.date);
    const requests = [append(ids.Lots, lots.head, { lot_id: lot.id, date, supplier: lot.supplier, item_count: items.length,
      purchase_price: lot.price / 100, extra_costs: lot.extra / 100, total_cost: total / 100, method: lot.method, paid_from: lot.paidFrom })];
    items.forEach((item, n) => requests.push(append(ids.Inventory, inventory.head, {
      item_id: `${lot.id}-${n + 1}`, category: lot.category, title: item.title, status: "In Stock",
      source: "bulk", acquired_date: date, cost: costs[n] / 100, notes: "", created_at: now.toISOString(), lot_id: lot.id })));
    if (lot.paidFrom !== "owned") requests.push(append(ids.Transactions, ledger.head, {
      txn_id: `txn-${lot.id}`, date, account: lot.paidFrom, signed_amount: -total / 100, type: "purchase", source_id: lot.id }));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    if (!(await rows(id, "Lots")).list.some((l) => l.lot_id === lot.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  async function sell(id, sale) {
    await assertTest(id);
    const inventory = await rows(id, "Inventory");
    const sales = await rows(id, "Sales");
    if (sales.list.some((s) => s.sale_id === sale.id)) return "already saved";
    const index = inventory.list.findIndex((r) => r.item_id === sale.itemId);
    const item = inventory.list[index];
    const deposits = await rows(id, "Deposits");
    const held = openDeposits(deposits.list).find((d) => d.item_id === sale.itemId);
    if (!item || !["In Stock", "Reserved"].includes(item.status)) throw new Error("This item is not in stock, so it cannot be sold.");
    if (held && !sale.depositApplied) throw new Error("This item has a deposit on hold. Apply it to the sale, or refund it first.");
    if (sale.depositApplied && !held) throw new Error("This item has no deposit on hold.");
    const date = dateSerial(sale.date);
    if (!(date >= item.acquired_date)) throw new Error("The sale date cannot be before the date you bought it.");
    const deposit = sale.depositApplied ? Math.round(held.amount * 100) : 0;
    const trade = sale.tradeIn?.cents ?? 0;
    if (sale.tradeIn && (!sale.tradeIn.title || trade <= 0)) throw new Error("Enter the trade-in item and its value.");
    const price = sale.etransfer + sale.cash + deposit + trade;
    if (price <= 0) throw new Error("Enter how much you were paid.");
    const cogs = Math.round(item.cost * 100);
    const profit = price - cogs - sale.fees - sale.shipping;
    const ids = await sheetIds(id);
    const ledger = await rows(id, "Transactions");
    const money = [["bank", sale.etransfer, "sale"], ["cash", sale.cash, "sale"], [sale.costsFrom, -sale.fees, "fees"], [sale.costsFrom, -sale.shipping, "shipping"]];
    const requests = [
      append(ids.Sales, sales.head, { sale_id: sale.id, item_id: sale.itemId, date, sale_price: price / 100,
        etransfer: sale.etransfer / 100, cash: sale.cash / 100, fees: sale.fees / 100, shipping: sale.shipping / 100,
        cogs: cogs / 100, net_profit: profit / 100, platform: sale.platform, deposit_applied: deposit / 100,
        trade_in_value: trade / 100, trade_in_item_id: trade ? `${sale.id}-trade` : "" }),
      setStatus(ids, inventory, sale.itemId, "Sold"),
      ...money.filter(([, cents]) => cents !== 0).map(([account, cents, type], n) =>
        append(ids.Transactions, ledger.head, { txn_id: `${sale.id}-${n}`, date, account, signed_amount: cents / 100, type, source_id: sale.id })),
    ];
    if (deposit) requests.push(append(ids.Deposits, deposits.head, { entry_id: `${sale.id}-dep`, deposit_id: held.deposit_id, item_id: sale.itemId,
      date, action: "applied", amount: deposit / 100, account: held.account, buyer: held.buyer, sale_id: sale.id }));
    if (trade) requests.push(append(ids.Inventory, inventory.head, { item_id: `${sale.id}-trade`, category: sale.tradeIn.category, title: sale.tradeIn.title,
      status: "In Stock", source: "trade_in", acquired_date: date, cost: trade / 100, notes: "", created_at: new Date().toISOString() }));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    const after = await rows(id, "Inventory");
    if (after.list.find((r) => r.item_id === sale.itemId)?.status !== "Sold") throw new Error("Could not confirm the sale. Check your sheet.");
    return "saved";
  }

  async function deposit(id, d) {
    await assertTest(id);
    const deposits = await rows(id, "Deposits");
    if (deposits.list.some((x) => x.entry_id === d.id)) return "already saved";
    const inventory = await rows(id, "Inventory");
    const item = inventory.list.find((r) => r.item_id === d.itemId);
    const open = openDeposits(deposits.list).find((x) => x.item_id === d.itemId);
    const ids = await sheetIds(id), ledger = await rows(id, "Transactions"), date = dateSerial(d.date);
    const requests = [];
    if (d.action === "received") {
      positive(d.cents);
      if (item?.status !== "In Stock") throw new Error("A deposit can only be taken on an item that is in stock.");
      requests.push(append(ids.Deposits, deposits.head, { entry_id: d.id, deposit_id: d.id, item_id: d.itemId, date, action: "received", amount: d.cents / 100, account: d.account, buyer: d.buyer }),
        append(ids.Transactions, ledger.head, { txn_id: `txn-${d.id}`, date, account: d.account, signed_amount: d.cents / 100, type: "deposit", source_id: d.id }),
        setStatus(ids, inventory, d.itemId, "Reserved"));
    } else {
      if (!open) throw new Error("This item has no deposit on hold.");
      requests.push(append(ids.Deposits, deposits.head, { entry_id: d.id, deposit_id: open.deposit_id, item_id: d.itemId, date, action: d.action, amount: open.amount, account: open.account, buyer: open.buyer }),
        setStatus(ids, inventory, d.itemId, "In Stock"));
      if (d.action === "refunded") requests.push(append(ids.Transactions, ledger.head, { txn_id: `txn-${d.id}`, date, account: open.account, signed_amount: -open.amount, type: "deposit_refund", source_id: d.id }));
    }
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    if (!(await rows(id, "Deposits")).list.some((x) => x.entry_id === d.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  async function refund(id, r) {
    await assertTest(id);
    const refunds = await rows(id, "Refunds");
    if (refunds.list.some((x) => x.refund_id === r.id)) return "already saved";
    const sale = live((await rows(id, "Sales")).list, "sale_id").find((s) => s.sale_id === r.saleId);
    if (!sale) throw new Error("That sale was not found.");
    positive(r.cents);
    const prior = live(refunds.list, "refund_id").filter((x) => x.sale_id === r.saleId);
    const limit = Math.round((sale.sale_price - Number(sale.trade_in_value || 0)) * 100) - prior.reduce((a, x) => a + Math.round(x.amount * 100), 0);
    if (r.cents > limit) throw new Error(`At most $${(limit / 100).toFixed(2)} can still be refunded on this sale.`);
    const inventory = await rows(id, "Inventory");
    if (r.returned && (inventory.list.find((i) => i.item_id === sale.item_id)?.status !== "Sold" || prior.some((x) => x.item_returned === "yes")))
      throw new Error("This item is not marked sold, so it cannot be returned to stock.");
    const ids = await sheetIds(id), ledger = await rows(id, "Transactions"), date = dateSerial(r.date);
    const requests = [
      append(ids.Refunds, refunds.head, { refund_id: r.id, sale_id: r.saleId, item_id: sale.item_id, date, amount: r.cents / 100, account: r.account,
        item_returned: r.returned ? "yes" : "no", cogs_recovered: r.returned ? sale.cogs : 0 }),
      append(ids.Transactions, ledger.head, { txn_id: `txn-${r.id}`, date, account: r.account, signed_amount: -r.cents / 100, type: "refund", source_id: r.id }),
    ];
    if (r.returned) requests.push(setStatus(ids, inventory, sale.item_id, "In Stock"));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    if (!(await rows(id, "Refunds")).list.some((x) => x.refund_id === r.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  // Moves a donor laptop's whole cost basis onto its parts. Anything scrapped is written off as a loss.
  async function partOut(id, p) {
    await assertTest(id);
    const history = await rows(id, "History");
    if (history.list.some((h) => h.event_id === p.id)) return "already saved";
    const inventory = await rows(id, "Inventory");
    const donor = inventory.list.find((r) => r.item_id === p.itemId);
    if (donor?.status !== "In Stock") throw new Error("Only an item that is in stock can be parted out.");
    const data = await load(id);
    const total = Math.round(donor.cost * 100) + data.costs.filter((c) => c.item_id === p.itemId).reduce((a, c) => a + Math.round(c.amount * 100), 0);
    if (p.writeOff < 0 || p.writeOff > total) throw new Error(`The write-off must be between $0 and $${(total / 100).toFixed(2)}.`);
    const items = parseLines(p.lines);
    const costs = allocate(total - p.writeOff, items, p.method);
    const ids = await sheetIds(id), expenses = await rows(id, "Expenses"), date = dateSerial(p.date);
    const requests = items.map((part, n) => append(ids.Inventory, inventory.head, { item_id: `${p.id}-p${n + 1}`, category: "Part", title: part.title,
      status: "In Stock", source: "salvage", acquired_date: date, cost: costs[n] / 100, notes: "", created_at: new Date().toISOString(), parent_item_id: p.itemId }));
    requests.push(setStatus(ids, inventory, p.itemId, "Parted out"),
      append(ids.History, history.head, { event_id: p.id, timestamp: new Date().toISOString(), item_id: p.itemId, action: "Parted out", after: `${items.length} parts` }));
    if (p.writeOff) requests.push(append(ids.Expenses, expenses.head, { expense_id: `${p.id}-wo`, item_id: "", date, category: "Write-off",
      description: `Scrapped from ${donor.title}`, amount: p.writeOff / 100 }));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    if (!(await rows(id, "History")).list.some((h) => h.event_id === p.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  // A part's cost moves onto the item it goes into, as a repair cost with no cash movement.
  async function install(id, v) {
    await assertTest(id);
    const repairs = await rows(id, "Repairs");
    if (repairs.list.some((r) => r.repair_id === v.id)) return "already saved";
    const inventory = await rows(id, "Inventory");
    const part = inventory.list.find((r) => r.item_id === v.partId);
    const target = inventory.list.find((r) => r.item_id === v.targetId);
    if (part?.status !== "In Stock" || part.category !== "Part") throw new Error("That part is not in stock.");
    if (!target || !["In Stock", "Reserved"].includes(target.status)) throw new Error("Choose an item that is in stock.");
    const ids = await sheetIds(id);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: [
      append(ids.Repairs, repairs.head, { repair_id: v.id, item_id: v.targetId, date: dateSerial(v.date), description: `Installed ${part.title} [${part.item_id}]`, cost: part.cost }),
      setStatus(ids, inventory, v.partId, "Installed"),
    ] });
    if (!(await rows(id, "Repairs")).list.some((r) => r.repair_id === v.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  async function setPrice(id, p, now = new Date()) {
    await assertTest(id);
    const history = await rows(id, "History");
    if (history.list.some((h) => h.event_id === p.eventId)) return "already saved";
    const inventory = await rows(id, "Inventory");
    const index = inventory.list.findIndex((r) => r.item_id === p.itemId);
    const item = inventory.list[index];
    if (item?.status !== "In Stock") throw new Error("Only an item that is in stock can be repriced.");
    if (Number(item.version || 0) !== p.version) throw new Error("This item changed on another screen. Reload and try again.");
    if (!(p.cents > 0)) throw new Error("Enter a price above zero.");
    const changes = { list_price: p.cents / 100, version: p.version + 1 };
    if (!item.original_list_price) {
      changes.original_list_price = p.cents / 100;
      changes.listed_date = Math.floor(now.getTime() / 86400000) + 25569;
    }
    const ids = await sheetIds(id);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: [...setCells(ids.Inventory, inventory, index, changes),
      append(ids.History, history.head, { event_id: p.eventId, timestamp: now.toISOString(), item_id: p.itemId, action: "Price updated",
        before: JSON.stringify({ list_price: item.list_price }), after: JSON.stringify({ list_price: p.cents / 100, reason: p.reason }) })] });
    if (!(await rows(id, "History")).list.some((h) => h.event_id === p.eventId)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  async function saveRules(id, r, now = new Date()) {
    await assertTest(id);
    parseRules(r.text);
    const history = await rows(id, "History");
    if (history.list.some((h) => h.event_id === r.eventId)) return "already saved";
    const settings = await rows(id, "Settings");
    const at = settings.list.findIndex((s) => s.key === "aging_rules");
    const ids = await sheetIds(id);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: [
      ...(at < 0 ? [append(ids.Settings, settings.head, { key: "aging_rules", value: r.text })] : setCells(ids.Settings, settings, at, { value: r.text })),
      append(ids.History, history.head, { event_id: r.eventId, timestamp: now.toISOString(), item_id: "", action: "Pricing rules changed",
        before: at < 0 ? DEFAULT_RULES : settings.list[at].value, after: r.text }),
    ] });
    if (!(await rows(id, "History")).list.some((h) => h.event_id === r.eventId)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  async function setOpening(id, bank, cash, today) {
    await assertTest(id);
    const ledger = await rows(id, "Transactions");
    if (ledger.list.some((t) => t.type === "opening")) return "already saved";
    const ids = await sheetIds(id);
    const date = dateSerial(today);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: [["bank", bank], ["cash", cash]].map(([account, cents]) =>
      append(ids.Transactions, ledger.head, { txn_id: `opening-${account}`, date, account, signed_amount: cents / 100, type: "opening", source_id: "" })) });
    return "saved";
  }

  const setStatus = (ids, inventory, itemId, status) => ({ updateCells: {
    start: { sheetId: ids.Inventory, rowIndex: inventory.list.findIndex((r) => r.item_id === itemId) + 1, columnIndex: inventory.head.indexOf("status") },
    rows: [{ values: [cell(status)] }], fields: "userEnteredValue" } });

  async function addCost(id, c) {
    await assertTest(id);
    const [tab, key, column] = c.kind === "repair" ? ["Repairs", "repair_id", "cost"] : ["Expenses", "expense_id", "amount"];
    const table = await rows(id, tab);
    if (table.list.some((r) => r[key] === c.id)) return "already saved";
    if (c.cents <= 0) throw new Error("Enter an amount above zero.");
    if (c.kind === "repair" && !c.itemId) throw new Error("Choose the item that was repaired.");
    const ids = await sheetIds(id);
    const ledger = await rows(id, "Transactions");
    const date = dateSerial(c.date);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: [
      append(ids[tab], table.head, { [key]: c.id, item_id: c.itemId, date, category: c.category, description: c.description, [column]: c.cents / 100 }),
      append(ids.Transactions, ledger.head, { txn_id: `txn-${c.id}`, date, account: c.paidFrom, signed_amount: -c.cents / 100, type: c.kind, source_id: c.id }),
    ] });
    if (!(await rows(id, tab)).list.some((r) => r[key] === c.id)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }

  // Undo writes opposite entries. The original rows stay in the sheet.
  async function undo(id, type, key, today) {
    await assertTest(id);
    const inventory = await rows(id, "Inventory");
    const ids = await sheetIds(id);
    const ledger = await rows(id, "Transactions");
    const date = dateSerial(today);
    const inventoryHistory = await rows(id, "History");
    const requests = [];
    if (type === "item") {
      const item = inventory.list.find((r) => r.item_id === key);
      if (item?.status === "Removed") return "already saved";
      const data = await load(id);
      if (item?.status !== "In Stock" || item.lot_id || data.costs.some((c) => c.item_id === key))
        throw new Error("Only a single unsold item with no repairs or expenses can be removed.");
      requests.push(setStatus(ids, inventory, key, "Removed"));
    } else if (type === "salvage") {
      const donor = inventory.list.find((r) => r.item_id === (inventoryHistory.list.find((h) => h.event_id === key)?.item_id));
      if (donor?.status !== "Parted out") return "already saved";
      const parts = inventory.list.filter((r) => r.parent_item_id === donor.item_id && r.source === "salvage" && r.status !== "Removed");
      if (parts.some((r) => r.status !== "In Stock")) throw new Error("Some parts were already sold or installed, so this cannot be undone.");
      requests.push(setStatus(ids, inventory, donor.item_id, "In Stock"), ...parts.map((r) => setStatus(ids, inventory, r.item_id, "Removed")));
      const expenses = await rows(id, "Expenses");
      const scrapped = live(expenses.list, "expense_id").find((e) => e.expense_id === `${key}-wo`);
      if (scrapped) requests.push(append(ids.Expenses, expenses.head, { ...scrapped, expense_id: `void-${scrapped.expense_id}`, amount: -scrapped.amount, reverses_id: scrapped.expense_id, date }));
    } else if (type === "install") {
      const repairs = await rows(id, "Repairs");
      const original = repairs.list.find((r) => r.repair_id === key);
      if (!original) throw new Error("That entry was not found.");
      if (repairs.list.some((r) => r.reverses_id === key)) return "already saved";
      const partId = /\[(.+)\]$/.exec(original.description)[1];
      requests.push(append(ids.Repairs, repairs.head, { ...original, repair_id: `void-${key}`, cost: -original.cost, reverses_id: key, date }), setStatus(ids, inventory, partId, "In Stock"));
    } else {
      if (type === "transfer" || type === "personal") {
        if (ledger.list.some((t) => t.txn_id.startsWith("void-") && t.source_id === key)) return "already saved";
      } else {
      const [tab, idColumn] = { sale: ["Sales", "sale_id"], repair: ["Repairs", "repair_id"], expense: ["Expenses", "expense_id"], loan: ["Loans", "entry_id"], deposit: ["Deposits", "entry_id"], refund: ["Refunds", "refund_id"] }[type];
      const table = await rows(id, tab);
      if (table.list.some((r) => r.reverses_id === key)) return "already saved";
      const original = table.list.find((r) => r[idColumn] === key);
      if (!original) throw new Error("That entry was not found.");
      const opposite = Object.fromEntries(Object.entries(original).map(([k, v]) => [k, moneyColumns.includes(k) || k === "cost" ? -v : v]));
      requests.push(append(ids[tab], table.head, { ...opposite, [idColumn]: `void-${key}`, date, reverses_id: key }));
      const status = inventory.list.find((r) => r.item_id === original.item_id)?.status;
      if (type === "sale") {
        if (live((await rows(id, "Refunds")).list, "refund_id").some((r) => r.sale_id === key)) throw new Error("Undo this sale's refunds first.");
        const trade = inventory.list.find((r) => r.item_id === original.trade_in_item_id);
        if (trade && trade.status !== "In Stock") throw new Error("The trade-in item was already sold, so this sale cannot be undone.");
        const deposits = await rows(id, "Deposits");
        const applied = deposits.list.find((d) => d.sale_id === key && d.action === "applied");
        requests.push(setStatus(ids, inventory, original.item_id, applied ? "Reserved" : "In Stock"));
        if (trade) requests.push(setStatus(ids, inventory, trade.item_id, "Removed"));
        if (applied) requests.push(append(ids.Deposits, deposits.head, { ...applied, entry_id: `void-${applied.entry_id}`, amount: -applied.amount, reverses_id: applied.entry_id }));
      }
      if (type === "deposit") requests.push(setStatus(ids, inventory, original.item_id, original.action === "received" ? "In Stock" : "Reserved"));
      if (type === "refund" && original.item_returned === "yes") {
        if (status !== "In Stock") throw new Error("The returned item is no longer in stock, so this refund cannot be undone.");
        requests.push(setStatus(ids, inventory, original.item_id, "Sold"));
      }
      }
    }
    for (const t of ledger.list.filter((t) => t.source_id === key && t.type !== "reversal")) {
      requests.push(append(ids.Transactions, ledger.head, { txn_id: `void-${t.txn_id}`, date, account: t.account, signed_amount: -t.signed_amount, type: "reversal", source_id: key }));
    }
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    return "saved";
  }

  async function load(id) {
    const tables = {};
    for (const tab of ["Inventory", "Sales", "Transactions", "Lots", "Repairs", "Expenses", "Loans", "Deposits", "Refunds", "History", "Settings"]) tables[tab] = (await rows(id, tab)).list;
    const cents = (v) => Math.round(v * 100);
    const items = tables.Inventory.filter((i) => i.status !== "Removed");
    const sales = live(tables.Sales, "sale_id");
    const costs = [
      ...live(tables.Repairs, "repair_id").map((r) => ({ ...r, kind: "repair", id: r.repair_id, amount: r.cost })),
      ...live(tables.Expenses, "expense_id").map((r) => ({ ...r, kind: "expense", id: r.expense_id })),
    ];
    const sold = new Set(sales.map((s) => s.item_id));
    // Costs on unsold items stay in stock value until the item sells.
    const counted = costs.filter((c) => !c.item_id || sold.has(c.item_id));
    const balance = (account) => tables.Transactions.filter((t) => t.account === account).reduce((a, t) => a + cents(t.signed_amount), 0);
    const loans = live(tables.Loans, "entry_id");
    const held = openDeposits(tables.Deposits);
    const forfeited = live(tables.Deposits, "entry_id").filter((d) => d.action === "forfeited");
    const refunds = live(tables.Refunds, "refund_id");
    const owed = {};
    for (const l of loans) owed[l.loan_id] = (owed[l.loan_id] ?? 0) + (l.kind === "borrow" ? 1 : -1) * cents(l.principal);
    const voided = new Set(tables.Transactions.filter((t) => t.type === "reversal").map((t) => t.source_id));
    const entries = tables.Transactions.filter((t) => ["transfer", "personal", "loan", "loan_payment"].includes(t.type)
      && !voided.has(t.source_id) && !(t.type === "transfer" && t.signed_amount > 0));
    return {
      items, sales, costs, lots: tables.Lots, owed, entries, deposits: held, refunds, forfeited, history: tables.History, backup: await backupStatus(id),
      rulesText: tables.Settings.find((s) => s.key === "aging_rules")?.value ?? DEFAULT_RULES,
      repayments: loans.filter((l) => l.kind === "repay"), transactions: tables.Transactions,
      heldTotal: held.reduce((a, d) => a + cents(d.amount), 0),
      loans: loans.filter((l) => l.kind === "borrow"),
      owedTotal: Object.values(owed).reduce((a, b) => a + b, 0),
      profit: sales.reduce((a, s) => a + cents(s.net_profit), 0) - counted.reduce((a, c) => a + cents(c.amount), 0)
        - loans.reduce((a, l) => a + cents(l.interest || 0), 0) + forfeited.reduce((a, d) => a + cents(d.amount), 0)
        + refunds.reduce((a, r) => a + cents(r.cogs_recovered || 0) - cents(r.amount), 0),
      bank: balance("bank"), cash: balance("cash"),
      hasOpening: tables.Transactions.some((t) => t.type === "opening"),
    };
  }
  const setCells = (sheetId, table, index, record) => Object.entries(record).map(([h, v]) => ({ updateCells: {
    start: { sheetId, rowIndex: index + 1, columnIndex: table.head.indexOf(h) },
    rows: [row([h], { [h]: v })], fields: "userEnteredValue,userEnteredFormat.numberFormat" } }));
  const detailsTab = (category) => ({ Laptop: "LaptopDetails", Car: "CarDetails" })[category];

  async function itemPage(id, itemId) {
    const item = (await rows(id, "Inventory")).list.find((r) => r.item_id === itemId);
    const tab = detailsTab(item.category);
    return {
      item, fields: tab ? TABS[tab].slice(1) : [],
      specs: (tab && (await rows(id, tab)).list.find((r) => r.item_id === itemId)) || {},
      history: (await rows(id, "History")).list.filter((r) => r.item_id === itemId),
      photos: (await rows(id, "Photos")).list.filter((r) => r.item_id === itemId && !r.removed_at),
    };
  }

  async function saveDetails(id, edit, now = new Date()) {
    await assertTest(id);
    const history = await rows(id, "History");
    if (history.list.some((h) => h.event_id === edit.eventId)) return "already saved";
    const inventory = await rows(id, "Inventory");
    const index = inventory.list.findIndex((r) => r.item_id === edit.itemId);
    const item = inventory.list[index];
    if (Number(item.version || 0) !== edit.version) throw new Error("This item changed on another screen. Reopen it and try again.");
    const changes = { title: edit.title, notes: edit.notes, version: edit.version + 1 };
    const price = edit.listPrice === null ? "" : edit.listPrice / 100;
    if (price !== item.list_price) {
      changes.list_price = price;
      if (price !== "" && !item.original_list_price) {
        changes.original_list_price = price;
        changes.listed_date = Math.floor(now.getTime() / 86400000) + 25569;
      }
    }
    const ids = await sheetIds(id);
    const requests = setCells(ids.Inventory, inventory, index, changes);
    let before = { title: item.title, notes: item.notes, list_price: item.list_price };
    const tab = detailsTab(item.category);
    if (tab) {
      const table = await rows(id, tab);
      const at = table.list.findIndex((r) => r.item_id === edit.itemId);
      const record = Object.fromEntries(TABS[tab].map((h) => [h, h === "item_id" ? edit.itemId : edit.specs[h] ?? ""]));
      requests.push(...(at < 0 ? [append(ids[tab], table.head, record)] : setCells(ids[tab], table, at, record)));
      before = { ...before, ...table.list[at] };
    }
    requests.push(append(ids.History, history.head, { event_id: edit.eventId, timestamp: now.toISOString(), item_id: edit.itemId,
      action: "price" in changes || "list_price" in changes ? "Price updated" : "Details edited",
      before: JSON.stringify(before), after: JSON.stringify({ title: edit.title, notes: edit.notes, list_price: price, ...edit.specs }) }));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    return "saved";
  }

  const DRIVE = "https://www.googleapis.com/drive/v3/files";
  async function photoFolder() {
    const name = "Inventory TEST photos", mimeType = "application/vnd.google-apps.folder";
    const q = encodeURIComponent(`name='${name}' and mimeType='${mimeType}' and trashed=false`);
    const found = (await call(`${DRIVE}?q=${q}`)).files?.[0];
    return (found ?? (await call(DRIVE, { name, mimeType }))).id;
  }
  async function addPhoto(id, itemId, photoId, blob) {
    await assertTest(id);
    const photos = await rows(id, "Photos");
    if (photos.list.some((p) => p.photo_id === photoId)) return "already saved";
    const meta = JSON.stringify({ name: `${photoId}.jpg`, parents: [await photoFolder()] });
    const body = new Blob([`--x\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--x\r\nContent-Type: image/jpeg\r\n\r\n`, blob, "\r\n--x--"]);
    const res = await fetcher("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "multipart/related; boundary=x" }, body });
    if (!res.ok) throw new Error(`The photo did not upload (${res.status}).`);
    const fileId = (await res.json()).id;
    const ids = await sheetIds(id);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: [append(ids.Photos, photos.head, { photo_id: photoId, item_id: itemId, file_id: fileId })] });
    return "saved";
  }
  async function removePhoto(id, photoId) {
    await assertTest(id);
    const photos = await rows(id, "Photos");
    const ids = await sheetIds(id);
    const at = photos.list.findIndex((p) => p.photo_id === photoId);
    await call(`${SHEETS}/${id}:batchUpdate`, { requests: setCells(ids.Photos, photos, at, { removed_at: new Date().toISOString() }) });
  }
  async function photoBlob(fileId) {
    const res = await fetcher(`${DRIVE}/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error("A photo could not be loaded.");
    return res.blob();
  }

  async function post(id, entries, [tab, key, value]) {
    const ids = await sheetIds(id);
    const requests = [];
    for (const [name, record] of entries) requests.push(append(ids[name], (await rows(id, name)).head, record));
    await call(`${SHEETS}/${id}:batchUpdate`, { requests });
    if (!(await rows(id, tab)).list.some((r) => r[key] === value)) throw new Error("Could not confirm the save. Press Save again.");
    return "saved";
  }
  const positive = (cents) => { if (!(cents > 0)) throw new Error("Enter an amount above zero."); };

  async function transfer(id, t) {
    await assertTest(id);
    if ((await rows(id, "Transactions")).list.some((x) => x.txn_id === `${t.id}-out`)) return "already saved";
    positive(t.cents);
    const date = dateSerial(t.date), entry = (suffix, account, sign) => ["Transactions",
      { txn_id: `${t.id}-${suffix}`, date, account, signed_amount: (sign * t.cents) / 100, type: "transfer", source_id: t.id }];
    return post(id, [entry("out", t.from, -1), entry("in", t.from === "bank" ? "cash" : "bank", 1)], ["Transactions", "txn_id", `${t.id}-in`]);
  }

  async function personal(id, p) {
    await assertTest(id);
    if ((await rows(id, "Transactions")).list.some((x) => x.txn_id === `txn-${p.id}`)) return "already saved";
    positive(p.cents);
    return post(id, [["Transactions", { txn_id: `txn-${p.id}`, date: dateSerial(p.date), account: p.account,
      signed_amount: (p.direction === "in" ? p.cents : -p.cents) / 100, type: "personal", source_id: p.id }]], ["Transactions", "txn_id", `txn-${p.id}`]);
  }

  async function loan(id, l) {
    await assertTest(id);
    const loans = await rows(id, "Loans");
    if (loans.list.some((x) => x.entry_id === l.id)) return "already saved";
    positive(l.principal);
    const borrow = l.kind === "borrow";
    const owed = (await load(id)).owed[l.loanId] ?? 0;
    if (!borrow && l.principal > owed) throw new Error(`Only $${(owed / 100).toFixed(2)} is still owed on this loan.`);
    const date = dateSerial(l.date);
    return post(id, [
      ["Loans", { entry_id: l.id, loan_id: l.loanId, date, lender: l.lender, kind: l.kind, principal: l.principal / 100, interest: l.interest / 100, account: l.account }],
      ["Transactions", { txn_id: `txn-${l.id}`, date, account: l.account, signed_amount: (borrow ? l.principal : -(l.principal + l.interest)) / 100,
        type: borrow ? "loan" : "loan_payment", source_id: l.id }],
    ], ["Loans", "entry_id", l.id]);
  }

  // Records the balance you say is real. The difference is saved as a visible correction.
  async function reconcile(id, r) {
    await assertTest(id);
    if ((await rows(id, "Reconciliations")).list.some((x) => x.rec_id === r.id)) return "already saved";
    const ledger = await rows(id, "Transactions");
    const calculated = ledger.list.filter((t) => t.account === r.account).reduce((a, t) => a + Math.round(t.signed_amount * 100), 0);
    const difference = r.actual - calculated, date = dateSerial(r.date);
    const entries = [["Reconciliations", { rec_id: r.id, date, account: r.account, actual_balance: r.actual / 100, calculated_balance: calculated / 100, difference: difference / 100 }]];
    if (difference) entries.push(["Transactions", { txn_id: `txn-${r.id}`, date, account: r.account, signed_amount: difference / 100, type: "adjustment", source_id: r.id }]);
    return post(id, entries, ["Reconciliations", "rec_id", r.id]);
  }

  return { transfer, personal, loan, reconcile, itemPage, saveDetails, addPhoto, removePhoto, photoBlob, findOrCreate, upgrade, buyLot, addCost, undo, deposit, refund, partOut, install, setPrice, saveRules, upgradePlan, snapshot, exportXlsx, addItem, sell, setOpening, load };
}
