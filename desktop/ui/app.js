// Connect page. Runs on the bundled local origin only, where window.__TAURI__ exists.
const { invoke } = window.__TAURI__.core;

const $ = (id) => document.getElementById(id);
const settingsMode = new URLSearchParams(location.search).get("settings") === "1";

function showForm(settings) {
  $("serverUrl").value = settings.serverUrl;
  $("channel").value = settings.channel;
  $("form").hidden = false;
}

async function connect() {
  const settings = await invoke("get_settings");
  $("hint").hidden = true;
  $("actions").hidden = true;
  $("status").textContent = "Connecting to " + settings.serverUrl + "...";
  const ok = await invoke("check_server");
  if (ok) {
    await invoke("open_server");
    return;
  }
  $("status").textContent = "Can't reach " + settings.serverUrl;
  $("hint").hidden = false;
  $("actions").hidden = false;
  showForm(settings);
}

$("retry").addEventListener("click", () => connect().catch(fail));

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("error").hidden = true;
  try {
    await invoke("save_settings", {
      settings: { serverUrl: $("serverUrl").value, channel: $("channel").value },
    });
    await connect();
  } catch (err) {
    fail(err);
  }
});

function fail(err) {
  $("error").textContent = String(err);
  $("error").hidden = false;
}

async function init() {
  if (settingsMode) {
    $("status").textContent = "Server settings";
    showForm(await invoke("get_settings"));
    return;
  }
  await connect();
}

init().catch(fail);
