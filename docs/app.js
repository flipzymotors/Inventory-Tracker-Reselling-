import { client, parseMoney } from "./logic.js";
const $ = (id) => document.getElementById(id);
const say = (text) => ($("status").textContent = text);
const money = (n) => Number(n).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
let api, sheetId, itemId = crypto.randomUUID();
$("clientId").value = localStorage.getItem("clientId") ?? "";
$("setup").hidden = !!$("clientId").value;

async function refresh() {
  const items = await api.items(sheetId);
  $("list").replaceChildren(...items.reverse().map((i) => {
    const li = document.createElement("li");
    const name = document.createElement("span"), cost = document.createElement("strong");
    name.textContent = i.title; cost.textContent = money(i.cost);
    li.append(name, cost);
    return li;
  }));
  $("total").textContent = `${items.length} in stock, ${money(items.reduce((a, i) => a + Number(i.cost), 0))} at cost`;
}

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
