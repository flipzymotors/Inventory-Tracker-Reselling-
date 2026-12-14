export const TITLE = "Inventory TEST (app)";
export const TABS = {
  Inventory: ["item_id", "category", "title", "status", "source", "acquired_date", "cost", "notes", "created_at"],
  Transactions: ["txn_id", "date", "account", "signed_amount", "type", "source_id"],
  Settings: ["key", "value"],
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
    const data = await call(`${SHEETS}/${id}/values/${tab}?valueRenderOption=UNFORMATTED_VALUE`);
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
        return h === "date" || h === "acquired_date" ? format(c, "DATE", "yyyy-mm-dd") : c;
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
  return { findOrCreate, addItem, items: async (id) => (await rows(id, "Inventory")).list };
}
