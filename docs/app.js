import { client, parseMoney, periodRange, report, parseRules, suggest, DEFAULT_RULES, dateSerial } from "./logic.js";
import { bars, bucketize } from "./charts.js";
const $ = (id) => document.getElementById(id);
const say = (text) => ($("status").textContent = text);
const money = (n) => Number(n).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
let api, sheetId, itemId = crypto.randomUUID();
$("clientId").value = localStorage.getItem("clientId") ?? "";
$("setup").hidden = !!$("clientId").value;

let selling, partingOut, installing, saleId, refunding, depositing, data, lotId = crypto.randomUUID(), costId = crypto.randomUUID();
const cents = (text) => parseMoney(text || "0");
const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
const button = (text, onclick) => { const b = el("button", text); b.type = "button"; b.onclick = onclick; return b; };

function show(view) {
  for (const id of ["dash", "pricing", "backups", "stock", "add", "bulk", "costs", "money", "item"]) $(id).hidden = id !== view;
  document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
}
document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => show(b.dataset.view)));

function render() {
  const supplier = (i) => data.lots.find((l) => l.lot_id === i.lot_id)?.supplier ?? "";
  const query = $("search").value.toLowerCase(), status = $("filter").value;
  const shown = data.items.filter((i) => (!status || i.status === status) && `${i.title} ${supplier(i)}`.toLowerCase().includes(query));
  const extras = (i) => data.costs.filter((c) => c.item_id === i.item_id).reduce((a, c) => a + Number(c.amount), 0);
  $("list").replaceChildren(...shown.reverse().map((i) => {
    const sale = i.status === "Sold" ? data.sales.findLast((s) => s.item_id === i.item_id) : undefined;
    const held = data.deposits.find((d) => d.item_id === i.item_id);
    const note = [supplier(i), sale ? `sold ${money(sale.sale_price)}, profit ${money(sale.net_profit - extras(i))}` : ""].filter(Boolean).join(" · ");
    const chip = el("span", i.status);
    chip.className = `chip ${i.status.replace(/\s/g, "").toLowerCase()}`;
    const primary = [button("Open", () => open(i.item_id).catch((e) => say(e.message)))], more = [];
    if (sale) more.push(button("Refund", () => openRefund(sale, i)), button("Undo sale", () => undo("sale", sale.sale_id, `Undo the sale of ${i.title}?`)));
    else if (["Parted out", "Installed"].includes(i.status)) {
      const parted = i.status === "Parted out";
      const key = parted ? data.items.find((c) => c.parent_item_id === i.item_id)?.item_id.replace(/-p\d+$/, "")
        : data.costs.find((c) => c.kind === "repair" && c.description.endsWith(`[${i.item_id}]`))?.id;
      if (key) more.push(button("Undo", () => undo(parted ? "salvage" : "install", key, "Undo this?")));
    } else {
      const sell = button("Sell", () => {
        selling = i.item_id;
        $("sell").reset();
        saleId = crypto.randomUUID();
        $("applyBox").hidden = !held;
        $("applyDeposit").checked = !!held;
        $("sellTitle").textContent = `Sell ${i.title}`;
        $("sell").hidden = false;
      });
      sell.className = "primary";
      primary.push(sell);
      if (i.status === "In Stock" && i.category === "Part") more.push(button("Install", () => openInstall(i)));
      if (i.status === "In Stock" && i.category !== "Part") more.push(button("Part out", () => openPartOut(i)));
      if (i.status === "In Stock") more.push(button("Deposit", () => openDeposit(i)));
      if (held) more.push(button("Refund deposit", () => closeDeposit(i, held, "refunded", `Give back the ${money(held.amount)} deposit?`)),
        button("Keep deposit", () => closeDeposit(i, held, "forfeited", `Keep the ${money(held.amount)} deposit as income?`)));
      if (!i.lot_id && !extras(i)) more.push(button("Remove", () => undo("item", i.item_id, `Remove ${i.title}? Its payment will be reversed.`)));
    }
    const actions = el("div", ...primary);
    actions.className = "actions";
    if (more.length) {
      const menu = el("details", el("summary", "More"), el("div", ...more));
      menu.className = "more";
      menu.lastChild.onclick = () => menu.removeAttribute("open");
      actions.append(menu);
    }
    return el("li", el("div", el("b", i.title), el("small", note || i.category)), chip, el("span", money(Number(i.cost) + extras(i))), actions);
  }));
  $("costList").replaceChildren(...[...data.costs].reverse().map((c) => {
    const item = data.items.find((i) => i.item_id === c.item_id);
    return el("li", el("div", c.description, el("small", `${money(c.amount)}, ${item?.title ?? "General business"}`)),
      button("Undo", () => undo(c.kind, c.id, `Undo ${c.description}?`)));
  }));
  $("costItem").replaceChildren(new Option("General business (no item)", ""), ...data.items.map((i) => new Option(i.title, i.item_id)));
  $("lots").replaceChildren(...[...data.lots].reverse().map((l) => {
    const items = data.items.filter((i) => i.lot_id === l.lot_id);
    const sold = data.sales.filter((s) => items.some((i) => i.item_id === s.item_id));
    const back = sold.reduce((a, s) => a + Number(s.sale_price), 0);
    return el("li", el("div", l.supplier, el("small", `${sold.length} of ${items.length} sold. ${money(back)} back on ${money(l.total_cost)}`)),
      button("View", () => { $("search").value = l.supplier; $("filter").value = ""; render(); }));
  }));
}
const today = () => new Date().toLocaleDateString("en-CA");
async function undo(type, key, question) {
  if (!confirm(question)) return;
  try {
    say("Saving…");
    await api.undo(sheetId, type, key, today());
    say("Undone.");
    await refresh();
  } catch (e) { say(e.message); }
}
let page, eventId;
const day = (serial) => new Date((serial - 25569) * 86400000).toISOString().slice(0, 10);

async function open(itemId) {
  say("Loading…");
  page = await api.itemPage(sheetId, itemId);
  eventId = crypto.randomUUID();
  const { item, specs, fields } = page, form = $("edit");
  const sale = page.item.status === "Sold" ? data.sales.findLast((s) => s.item_id === itemId) : undefined;
  const costs = data.costs.filter((c) => c.item_id === itemId);
  const total = Number(item.cost) + costs.reduce((a, c) => a + Number(c.amount), 0);
  const held = Math.floor((sale ? sale.date : Date.now() / 86400000 + 25569) - item.acquired_date);
  $("itemName").textContent = item.title;
  $("itemSummary").textContent = `${item.status}. Bought ${day(item.acquired_date)} for ${money(item.cost)}, total cost ${money(total)}. Held ${held} days.` +
    (sale ? ` Sold ${money(sale.sale_price)}, profit ${money(sale.net_profit - (total - item.cost))}.`
      : item.list_price !== "" && item.list_price !== undefined ? ` Profit at asking price ${money(item.list_price - total)}.` : "");
  form.elements.title.value = item.title;
  form.elements.notes.value = item.notes;
  form.elements.listPrice.value = item.list_price ?? "";
  $("specs").replaceChildren(...fields.map((f) => {
    const input = el("input");
    input.name = f;
    input.value = specs[f] ?? "";
    return el("label", f.replaceAll("_", " "), input);
  }));
  $("history").replaceChildren(...[
    `${day(item.acquired_date)}: Purchased`,
    ...costs.map((c) => `${day(c.date)}: ${c.kind} ${money(c.amount)}, ${c.description}`),
    ...page.history.map((h) => `${h.timestamp.slice(0, 10)}: ${h.action}`),
    ...(sale ? [`${day(sale.date)}: Sold`] : []),
  ].sort().map((text) => el("li", text)));
  $("photos").replaceChildren();
  show("item");
  for (const p of page.photos) {
    const img = el("img");
    img.alt = item.title;
    img.src = URL.createObjectURL(await api.photoBlob(p.file_id));
    $("photos").append(el("figure", img, button("Remove", async () => {
      if (!confirm("Remove this photo?")) return;
      try { await api.removePhoto(sheetId, p.photo_id); await open(itemId); } catch (e) { say(e.message); }
    })));
  }
  say("Ready.");
}
$("back").onclick = () => show("stock");

async function shrink(file) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  const canvas = el("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.82));
}
$("photoInput").onchange = async (event) => {
  const itemId = page.item.item_id;
  try {
    for (const file of event.target.files) {
      say("Uploading photo…");
      await api.addPhoto(sheetId, itemId, crypto.randomUUID(), await shrink(file));
    }
    await open(itemId);
  } catch (e) { say(e.message); }
  event.target.value = "";
};
$("edit").onsubmit = (event) => submit(event, async (d) => {
  const { title, notes, listPrice, ...specs } = d;
  await api.saveDetails(sheetId, { eventId, itemId: page.item.item_id, version: Number(page.item.version || 0),
    title, notes, specs, listPrice: listPrice === "" ? null : parseMoney(listPrice) });
  await refresh();
  await open(page.item.item_id);
});
$("search").oninput = $("filter").onchange = render;

async function refresh() {
  data = await api.load(sheetId);
  const stock = data.items.filter((i) => ["In Stock", "Reserved"].includes(i.status));
  const stockCost = stock.reduce((a, i) => a + Number(i.cost), 0) + data.costs.filter((c) => stock.some((i) => i.item_id === c.item_id)).reduce((a, c) => a + Number(c.amount), 0);
  $("loanSel").replaceChildren(new Option("New loan", ""), ...data.loans.filter((l) => data.owed[l.loan_id] > 0)
    .map((l) => new Option(`${l.lender}, ${money(data.owed[l.loan_id] / 100)} owed`, l.loan_id)));
  $("moneyList").replaceChildren(...[...data.entries].reverse().map((t) => {
    const kind = { transfer: "transfer", personal: "personal", loan: "loan", loan_payment: "loan" }[t.type];
    return el("li", el("div", `${t.type.replace("_", " ")} ${money(Math.abs(t.signed_amount))}`, el("small", `${t.account}, ${day(t.date)}`)),
      button("Undo", () => undo(kind, t.source_id, "Undo this entry?")));
  }));
  const worth = (data.bank + data.cash - data.owedTotal - data.heldTotal) / 100 + stockCost;
  $("stats").replaceChildren(...[["Bank", money(data.bank / 100)], ["Cash", money(data.cash / 100)], ["Stock at cost", money(stockCost)], ["Net worth (with personal money)", money(worth)]]
    .map(([label, value]) => { const d = el("div", label, el("b", String(value))); d.className = "stat"; return d; }));
  $("facts").textContent = `${stock.length} in stock · ${data.sales.length} sold · net profit ${money(data.profit / 100)} · owed ${money(data.owedTotal / 100)} · deposits held ${money(data.heldTotal / 100)} · last backup ${backupText(data.backup)}`;
  $("opening").hidden = data.hasOpening;
  render();
  renderDash();
  renderPricing();
}

async function submit(event, work) {
  event.preventDefault();
  const form = event.target, button = form.querySelector("button");
  button.disabled = true;
  try {
    say("Saving…");
    await work(Object.fromEntries(new FormData(form)));
    say("Saved.");
    await refresh();
  } catch (e) { say(e.message); } finally { button.disabled = false; }
}
$("lot").onsubmit = (event) => submit(event, async (d) => {
  await api.buyLot(sheetId, { ...d, id: lotId, price: cents(d.price), extra: cents(d.extra) });
  lotId = crypto.randomUUID();
  event.target.reset();
  show("stock");
});
$("cost").onsubmit = (event) => submit(event, async (d) => {
  await api.addCost(sheetId, { ...d, id: costId, cents: cents(d.amount) });
  costId = crypto.randomUUID();
  event.target.reset();
});
const ids = {};
const once = (name) => (ids[name] ??= crypto.randomUUID());
const done = (name, event) => { delete ids[name]; event.target.reset(); };
$("transfer").onsubmit = (event) => submit(event, async (d) => {
  await api.transfer(sheetId, { id: once("transfer"), from: d.from, cents: cents(d.amount), date: d.date }); done("transfer", event);
});
$("personal").onsubmit = (event) => submit(event, async (d) => {
  await api.personal(sheetId, { id: once("personal"), direction: d.direction, account: d.account, cents: cents(d.amount), date: d.date }); done("personal", event);
});
$("loan").onsubmit = (event) => submit(event, async (d) => {
  const borrow = d.loanId === "";
  if (borrow && !d.lender.trim()) throw new Error("Enter who you are borrowing from.");
  const lender = borrow ? d.lender.trim() : data.loans.find((l) => l.loan_id === d.loanId).lender;
  await api.loan(sheetId, { id: once("loan"), loanId: borrow ? once("loanId") : d.loanId, lender, kind: borrow ? "borrow" : "repay",
    principal: cents(d.amount), interest: cents(d.interest), account: d.account, date: d.date });
  delete ids.loanId; done("loan", event);
});
$("check").onsubmit = (event) => submit(event, async (d) => {
  const actual = cents(d.actual), calculated = data[d.account];
  if (!confirm(`Your records say ${money(calculated / 100)}. You entered ${money(actual / 100)}. Save a correction of ${money((actual - calculated) / 100)}?`)) throw new Error("Nothing was saved.");
  await api.reconcile(sheetId, { id: once("check"), account: d.account, actual, date: today() }); done("check", event);
});
function openDeposit(i) {
  depositing = i;
  $("deposit").reset();
  $("depositTitle").textContent = `Deposit for ${i.title}`;
  $("deposit").hidden = false;
  $("deposit").scrollIntoView();
}
function openRefund(sale, i) {
  refunding = sale;
  $("refund").reset();
  $("refundTitle").textContent = `Refund for ${i.title}`;
  $("refund").hidden = false;
  $("refund").scrollIntoView();
}
async function closeDeposit(i, held, action, question) {
  if (!confirm(question)) return;
  try {
    say("Saving…");
    await api.deposit(sheetId, { id: crypto.randomUUID(), action, itemId: i.item_id, date: today() });
    say("Saved.");
    await refresh();
  } catch (e) { say(e.message); }
}
$("deposit").onsubmit = (event) => submit(event, async (d) => {
  await api.deposit(sheetId, { id: once("deposit"), action: "received", itemId: depositing.item_id, cents: cents(d.amount), account: d.account, buyer: d.buyer, date: d.date });
  done("deposit", event);
  $("deposit").hidden = true;
});
$("refund").onsubmit = (event) => submit(event, async (d) => {
  await api.refund(sheetId, { id: once("refund"), saleId: refunding.sale_id, cents: cents(d.amount), account: d.account, returned: d.returned === "yes", date: d.date });
  done("refund", event);
  $("refund").hidden = true;
});
$("cancelDeposit").onclick = () => ($("deposit").hidden = true);
$("cancelRefund").onclick = () => ($("refund").hidden = true);
function openPartOut(i) {
  partingOut = i;
  $("partout").reset();
  $("partoutTitle").textContent = `Part out ${i.title}`;
  $("partout").hidden = false;
  $("partout").scrollIntoView();
}
function openInstall(i) {
  installing = i;
  $("install").reset();
  $("installTitle").textContent = `Install ${i.title}`;
  $("installTo").replaceChildren(...data.items.filter((x) => ["In Stock", "Reserved"].includes(x.status) && x.category !== "Part").map((x) => new Option(x.title, x.item_id)));
  $("install").hidden = false;
  $("install").scrollIntoView();
}
$("partout").onsubmit = (event) => submit(event, async (d) => {
  await api.partOut(sheetId, { id: once("partout"), itemId: partingOut.item_id, lines: d.lines, method: d.method, writeOff: cents(d.writeOff), date: d.date });
  done("partout", event);
  $("partout").hidden = true;
});
$("install").onsubmit = (event) => submit(event, async (d) => {
  await api.install(sheetId, { id: once("install"), partId: installing.item_id, targetId: d.targetId, date: d.date });
  done("install", event);
  $("install").hidden = true;
});
$("cancelPartout").onclick = () => ($("partout").hidden = true);
$("cancelInstall").onclick = () => ($("install").hidden = true);
function renderDash() {
  const kind = $("period").value;
  $("customDates").hidden = kind !== "custom";
  const range = periodRange(kind, today(), $("from").value, $("to").value);
  const { totals: t, events } = report(data, range), m = (v) => money(v / 100), has = t.soldCount > 0;
  $("report").replaceChildren(...[
    ["Revenue", m(t.revenue)], ["Cost of goods sold", m(t.cogs)], ["Gross profit", m(t.gross)], ["Expenses", m(t.expense)], ["Net profit", m(t.profit)],
    ["Inventory bought", m(t.bought)], ["Items sold", t.soldCount], ["Average profit per item", has ? m(t.avgProfit) : "n/a"],
    ["Average days to sell", has ? t.avgDays.toFixed(1) : "n/a"], ["Received by e-transfer", m(t.etransfer)], ["Received in cash", m(t.cash)],
    ["Spent from bank", m(t.spentBank)], ["Spent from cash", m(t.spentCash)],
  ].map(([label, value]) => { const d = el("div", label, el("b", String(value))); d.className = "stat"; return d; }));
  const { labels, key } = bucketize(events, range);
  const add = (title, names, series) => { const f = el("figure", el("figcaption", title), bars(document, title, names, series)); f.className = "chart"; f.style.margin = "0 0 12px"; return f; };
  const by = (field) => labels.map((l) => events.filter((e) => key(e.date) === l).reduce((a, e) => a + e[field], 0));
  const cats = [...new Set(events.filter((e) => !e.noProfit && e.profit).map((e) => e.category))];
  $("charts").replaceChildren(...(labels.length ? [
    add("Revenue, expenses and profit", labels, [{ name: "Revenue", color: "#2dd4bf", values: by("revenue") }, { name: "Expenses", color: "#f59e0b", values: by("expense") }, { name: "Net profit", color: "#60a5fa", values: by("profit") }]),
    add("Bought versus sold", labels, [{ name: "Inventory bought", color: "#a78bfa", values: by("bought") }, { name: "Revenue", color: "#2dd4bf", values: by("revenue") }]),
    add("Profit by category", cats, [{ name: "Net profit", color: "#60a5fa", values: cats.map((c) => events.filter((e) => e.category === c && !e.noProfit).reduce((a, e) => a + e.profit, 0)) }]),
  ] : [el("p", "No activity in this period.")]));
}
$("period").onchange = $("from").onchange = $("to").onchange = () => data && renderDash();
function renderPricing() {
  let set;
  try { set = parseRules(data.rulesText); } catch { set = parseRules(DEFAULT_RULES); }
  if (document.activeElement !== $("rules").elements.rules) $("rules").elements.rules.value = data.rulesText;
  const now = dateSerial(today()), c = (v) => Math.round(Number(v || 0) * 100), m = (v) => money(v / 100);
  const order = { reduce: 0, review: 1, wait: 2, unlisted: 3, ok: 4 };
  const list = data.items.filter((i) => i.status === "In Stock").map((i) => {
    const invested = c(i.cost) + data.costs.filter((k) => k.item_id === i.item_id).reduce((a, k) => a + c(k.amount), 0);
    const changes = data.history.filter((h) => h.item_id === i.item_id && h.action === "Price updated");
    const previous = changes.map((h) => { try { return JSON.parse(h.before).list_price; } catch { return ""; } }).filter((v) => v !== "" && v != null).map(c);
    const lastChange = changes.length ? Math.floor(Date.parse(changes.at(-1).timestamp) / 86400000) + 25569 : null;
    return { i, s: suggest(i, { invested, previous, lastChange, today: now, set }) };
  }).sort((a, b) => order[a.s.state] - order[b.s.state] || Number(!!b.s.flag) - Number(!!a.s.flag));
  $("priceList").replaceChildren(...(list.length ? list : [{ none: true }]).map((row) => {
    if (row.none) return el("li", "No items in stock.");
    const { i, s } = row, lines = [];
    lines.push(`Bought ${s.held} days ago${s.listed !== undefined ? `, listed ${s.listed} days ago` : ""}. Invested ${m(s.invested)}.`);
    if (s.asking !== undefined) {
      const earlier = s.previous.length ? `, earlier ${s.previous.map(m).join(", ")}` : "";
      lines.push(`Asking ${m(s.asking)} (first listed at ${m(s.original)}${earlier}). Profit at asking price ${m(s.profitNow)}, before selling fees.`);
    }
    lines.push(s.reason + (s.flag ? " Needs your attention." : ""));
    if (s.state === "reduce") {
      lines.push(`Suggested ${m(s.suggested)}: ${m(s.drop)} (${s.pct}%) lower. Profit after the reduction ${m(s.profitAfter)}.`);
      if (s.loss) lines.push(`WARNING: this is below your total cost. You would lose ${m(s.invested - s.suggested)}.`);
    }
    const li = el("li", el("div", i.title, ...lines.map((t) => el("small", t))));
    if (s.state === "reduce") li.append(button(`Approve ${m(s.suggested)}`, async () => {
      const warning = s.loss ? `\n\nWARNING: this is below your total cost of ${m(s.invested)}. It would be a loss.` : "";
      if (!confirm(`Change the asking price of ${i.title} from ${m(s.asking)} to ${m(s.suggested)}?${warning}`)) return;
      try {
        say("Saving…");
        await api.setPrice(sheetId, { eventId: crypto.randomUUID(), itemId: i.item_id, version: Number(i.version || 0), cents: s.suggested, reason: "Suggested reduction approved" });
        say("Price changed.");
        await refresh();
      } catch (e) { say(e.message); }
    }));
    li.append(button("Open", () => open(i.item_id).catch((e) => say(e.message))));
    return li;
  }));
}
$("rules").onsubmit = (event) => submit(event, (d) => api.saveRules(sheetId, { eventId: once("rules"), text: d.rules }).then(() => done("rules", event)));
function backupText(b) {
  if (!b) return "None yet";
  const days = Math.floor((Date.now() - Date.parse(b.when)) / 86400000);
  return `${b.status === "OK" ? "" : "FAILED, "}${days <= 0 ? "today" : `${days} days ago`}`;
}
$("backupNow").onclick = async () => {
  try {
    say("Making a backup…");
    await api.snapshot(sheetId, "manual backup");
    say("Backup saved in your Google Drive and checked against your sheet.");
  } catch (e) { say(e.message); }
};
$("download").onclick = async () => {
  try {
    say("Preparing the download…");
    const link = el("a");
    link.href = URL.createObjectURL(await api.exportXlsx(sheetId));
    link.download = `inventory-${today()}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    say("Downloaded.");
  } catch (e) { say(e.message); }
};
$("copyScript").onclick = async () => {
  try { await navigator.clipboard.writeText($("script").value); say("Copied. Now paste it into Apps Script."); } catch { say("Could not copy. Select the text and copy it by hand."); }
};
fetch("backup.gs").then((r) => r.text()).then((t) => ($("script").value = t)).catch(() => {});
$("cancel").onclick = () => ($("sell").hidden = true);
$("sell").onsubmit = (event) => submit(event, async (d) => {
  const tradeIn = d.tradeTitle.trim() ? { title: d.tradeTitle.trim(), category: d.tradeCategory, cents: cents(d.tradeValue) } : null;
  await api.sell(sheetId, { ...d, id: saleId, itemId: selling, depositApplied: d.applyDeposit === "on", tradeIn, etransfer: cents(d.etransfer), cash: cents(d.cash), fees: cents(d.fees), shipping: cents(d.shipping) });
  $("sell").hidden = true;
});
$("opening").onsubmit = (event) => submit(event, (d) =>
  api.setOpening(sheetId, cents(d.bank), cents(d.cash), new Date().toLocaleDateString("en-CA")));

$("connect").onclick = () => {
  const id = $("clientId").value.trim();
  if (!id.endsWith(".apps.googleusercontent.com")) { $("setup").hidden = false; return say("Paste your Google client ID first."); }
  if (!window.google) return say("Google sign-in is still loading. Press Connect again.");
  google.accounts.oauth2.initTokenClient({
    client_id: id,
    scope: "https://www.googleapis.com/auth/drive.file",
    error_callback: () => say("Sign-in was closed or blocked. Press Connect again."),
    callback: async (response) => {
      if (response.error) return say("Google did not grant access. Press Connect again.");
      localStorage.setItem("clientId", id);
      try {
        api = client(response.access_token);
        say("Opening your TEST sheet…");
        sheetId = await api.findOrCreate();
        const plan = await api.upgradePlan(sheetId);
        if (plan.length && !confirm(`This update changes your sheet: ${plan.join("; ")}. A backup copy will be made and checked first. Continue?`))
          return say("Update not applied. Press Connect to try again.");
        await api.upgrade(sheetId);
        await refresh();
        $("form").hidden = false; $("app").hidden = false; $("connect").textContent = "Reconnect"; $("setup").hidden = true;
        say("Connected.");
        show("dash");
      } catch (e) { say(e.message); }
    },
  }).requestAccessToken();
};

$("form").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(event.target));
    say("Saving…");
    await api.addItem(sheetId, { ...data, id: itemId, cents: parseMoney(data.cost) });
    itemId = crypto.randomUUID();
    event.target.reset();
    say("Saved.");
    await refresh();
  } catch (e) { say(e.message); } finally { button.disabled = false; }
};

for (const id of ["sell", "deposit", "refund", "partout", "install"]) $(id).classList.add("sheet");
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll("form.sheet:not([hidden])").forEach((f) => (f.hidden = true));
});
