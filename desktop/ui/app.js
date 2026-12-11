// Settings page. Runs on the bundled local origin only, where window.__TAURI__ exists.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const $ = (id) => document.getElementById(id);

function show(el, text) {
  el.textContent = text ? String(text) : "";
  el.hidden = !text;
}

function render(s) {
  $("serverUrl").value = s.serverUrl;
  $("channel").value = s.channel;
  $("account").textContent = s.signedIn ? "Signed in." : "Not signed in.";
  $("signIn").hidden = s.signedIn;
  $("signOut").hidden = !s.signedIn;
  $("keyStatus").textContent = s.hasTwelveDataKey ? "A Twelve Data key is saved." : "No Twelve Data key yet. Prices need one.";
  $("clearKey").hidden = !s.hasTwelveDataKey;
  $("twelveDataKey").value = "";
}

async function refresh() {
  render(await invoke("get_settings"));
}

function wire(el, event, fn, errorEl) {
  el.addEventListener(event, async (e) => {
    e.preventDefault();
    if (errorEl) show(errorEl, "");
    try {
      await fn();
    } catch (err) {
      show(errorEl || $("serverError"), err);
    }
  });
}

wire($("serverForm"), "submit", async () => {
  render(await invoke("save_settings", { settings: { serverUrl: $("serverUrl").value, channel: $("channel").value } }));
}, $("serverError"));

wire($("keyForm"), "submit", async () => {
  render(await invoke("set_twelve_data_key", { key: $("twelveDataKey").value }));
}, $("keyError"));

wire($("clearKey"), "click", async () => {
  render(await invoke("clear_twelve_data_key"));
}, $("keyError"));

wire($("signIn"), "click", () => invoke("sign_in"), $("serverError"));
wire($("signOut"), "click", async () => {
  await invoke("sign_out");
  await refresh();
}, $("serverError"));

$("version").textContent = window.__CLAUDIA_APP__ ? `Version ${window.__CLAUDIA_APP__.version} (${window.__CLAUDIA_APP__.platform})` : "";

listen("claudia://signed-in", refresh);
listen("claudia://signed-out", refresh);
refresh().catch((err) => show($("serverError"), err));
