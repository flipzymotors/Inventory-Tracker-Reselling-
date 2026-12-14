import { client, parseMoney } from "./logic.js";
const $ = (id) => document.getElementById(id);
const say = (text) => ($("status").textContent = text);
const money = (n) => Number(n).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
let api, sheetId, itemId = crypto.randomUUID();
$("clientId").value = localStorage.getItem("clientId") ?? "";
$("setup").hidden = !!$("clientId").value;

let selling;
const cents = (text) => parseMoney(text || "0");

async function refresh() {
  const data = await api.load(sheetId);
  $("list").replaceChildren(...[...data.items].reverse().map((i) => {
    const li = document.createElement("li"), name = document.createElement("span");
    const sale = data.sales.find((s) => s.item_id === i.item_id);
    name.textContent = `${i.title} (cost ${money(i.cost)})`;
    li.append(name);
    if (sale) li.append(`Sold ${money(sale.sale_price)}, profit ${money(sale.net_profit)}`);
    else {
      const button = document.createElement("button");
      button.textContent = "Sell";
      button.onclick = () => {
        selling = i.item_id;
        $("sell").reset();
        $("sellTitle").textContent = `Sell ${i.title}`;
        $("sell").hidden = false;
        $("sell").scrollIntoView();
      };
      li.append(button);
    }
    return li;
  }));
  const stock = data.items.filter((i) => i.status === "In Stock");
  $("total").textContent = `${stock.length} in stock, ${money(stock.reduce((a, i) => a + Number(i.cost), 0))} at cost. ` +
    `Profit from sales ${money(data.profit / 100)}. Bank ${money(data.bank / 100)}, cash ${money(data.cash / 100)}.`;
  $("opening").hidden = data.hasOpening;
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
        $("form").hidden = false; $("setup").hidden = true;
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
