import { client, parseMoney } from "./logic.js";
const $ = (id) => document.getElementById(id);
const say = (text) => ($("status").textContent = text);
const money = (n) => Number(n).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
let api, sheetId, itemId = crypto.randomUUID();
$("clientId").value = localStorage.getItem("clientId") ?? "";
$("setup").hidden = !!$("clientId").value;

let selling, data, lotId = crypto.randomUUID(), costId = crypto.randomUUID();
const cents = (text) => parseMoney(text || "0");
const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
const button = (text, onclick) => { const b = el("button", text); b.type = "button"; b.onclick = onclick; return b; };

function show(view) {
  for (const id of ["stock", "add", "bulk", "costs"]) $(id).hidden = id !== view;
  document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
}
document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => show(b.dataset.view)));

function render() {
  const supplier = (i) => data.lots.find((l) => l.lot_id === i.lot_id)?.supplier ?? "";
  const query = $("search").value.toLowerCase(), status = $("filter").value;
  const shown = data.items.filter((i) => (!status || i.status === status) && `${i.title} ${supplier(i)}`.toLowerCase().includes(query));
  const extras = (i) => data.costs.filter((c) => c.item_id === i.item_id).reduce((a, c) => a + Number(c.amount), 0);
  $("list").replaceChildren(...shown.reverse().map((i) => {
    const sale = data.sales.find((s) => s.item_id === i.item_id);
    let detail = `Cost ${money(Number(i.cost) + extras(i))}`;
    if (sale) detail += `. Sold ${money(sale.sale_price)}, profit ${money(sale.net_profit - extras(i))}`;
    const li = el("li", el("div", i.title, el("small", supplier(i) ? `${detail}. From ${supplier(i)}` : detail)));
    if (sale) li.append(button("Undo sale", () => undo("sale", sale.sale_id, `Undo the sale of ${i.title}?`)));
    else {
      li.append(button("Sell", () => {
        selling = i.item_id;
        $("sell").reset();
        $("sellTitle").textContent = `Sell ${i.title}`;
        $("sell").hidden = false;
        $("sell").scrollIntoView();
      }));
      if (!i.lot_id && !extras(i)) li.append(button("Remove", () => undo("item", i.item_id, `Remove ${i.title}? Its payment will be reversed.`)));
    }
    return li;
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
$("search").oninput = $("filter").onchange = render;

async function refresh() {
  data = await api.load(sheetId);
  const stock = data.items.filter((i) => i.status === "In Stock");
  $("stats").replaceChildren(...[
    ["Bank", money(data.bank / 100)], ["Cash", money(data.cash / 100)], ["Net profit", money(data.profit / 100)],
    ["Stock at cost", money(stock.reduce((a, i) => a + Number(i.cost), 0) + data.costs.filter((c) => stock.some((i) => i.item_id === c.item_id)).reduce((a, c) => a + Number(c.amount), 0))], ["In stock", stock.length], ["Sold", data.sales.length],
  ].map(([label, value]) => { const d = el("div", label, el("b", String(value))); d.className = "stat"; return d; }));
  $("opening").hidden = data.hasOpening;
  render();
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
$("cancel").onclick = () => ($("sell").hidden = true);
$("sell").onsubmit = (event) => submit(event, async (d) => {
  await api.sell(sheetId, { ...d, itemId: selling, etransfer: cents(d.etransfer), cash: cents(d.cash), fees: cents(d.fees), shipping: cents(d.shipping) });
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
        await api.upgrade(sheetId);
        await refresh();
        $("form").hidden = false; $("app").hidden = false; $("connect").textContent = "Reconnect"; $("setup").hidden = true;
        say("Connected.");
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
