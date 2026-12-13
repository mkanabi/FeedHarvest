// FeedHarvest side panel: settings, page detection, run control, batch jobs, export.

const DEFAULTS = {
  maxPosts: 100, maxComments: 1000, maxMinutes: 30, since: "",
  clickMin: 0.8, clickMax: 1.6, scrollMin: 2, scrollMax: 4,
  include: "", exclude: "", minReactions: 0, minComments: 0,
  skipSponsored: true, seeMore: true, allComments: true, includeReplies: true,
  batchMinComments: 1, batchMax: 50, batchPauseMin: 20, batchPauseMax: 45, batchSkipDone: true,
};
const FB_RE = /^https:\/\/(www|web)\.facebook\.com\//;
const POST_COLS = ["post_id", "source_type", "source_name", "source_url", "author", "author_profile", "text",
  "time", "time_iso", "reactions", "comments", "shares", "media_type", "image_urls", "link_url",
  "sponsored", "permalink", "scraped_at"];
const COMMENT_COLS = ["post_id", "comment_id", "parent_id", "type", "author", "author_profile", "text",
  "time", "time_iso", "reactions", "permalink", "post_url", "scraped_at"];
const TYPE_LABEL = { post: "Single post: post + comments", group: "Group feed: posts", page: "Page / profile: posts",
  feed: "News feed: posts", other: "No feed or post found here" };

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

let settings = { ...DEFAULTS };
let tabId = null;
let pageInfo = null;
let onFacebook = false;
let running = false;
let batch = { running: false, stop: false, waiter: null, tabId: null };

// ------------------------------------------------------------------ UI helpers
function setStatus(t) { $("status").textContent = t; }
function setBatch(t) { $("batchStatus").textContent = t; }
function log(t) {
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()}  ${t}`;
  $("log").prepend(line);
  while ($("log").childElementCount > 60) $("log").lastChild.remove();
}
function showAlert(t) { $("alert").textContent = t; $("alert").hidden = !t; }
function warnBlocked() {
  showAlert("Facebook showed a limit or block warning, so scraping stopped. Wait several hours, then use longer delays and smaller limits.");
  log("Stopped: Facebook limit/block warning detected.");
}

function render() {
  const p = pageInfo;
  if (!p && !onFacebook) {
    $("pageType").textContent = "Not on Facebook";
    $("pageName").textContent = "Open Facebook, then go to a group, Page or post to scrape it.";
  } else if (!p) {
    $("pageType").textContent = "Loading Facebook…";
    $("pageName").textContent = "";
  } else {
    $("pageType").textContent = TYPE_LABEL[p.type] || p.type;
    $("pageName").textContent = p.name || "";
  }
  const mode = p && p.type === "post" ? "comments" : "posts";
  $("start").textContent = mode === "comments" ? "Scrape post & comments" : "Scrape posts";
  $("start").disabled = !p || p.type === "other" || running || batch.running;
  $("batchStart").disabled = running || batch.running;
  $("stop").disabled = !running && !batch.running;
  $("sortNew").hidden = !(p && p.type === "group");
  $("openFb").hidden = onFacebook;
}

// ------------------------------------------------------------------ settings
async function loadSettings() {
  const { settings: s } = await chrome.storage.local.get("settings");
  settings = { ...DEFAULTS, ...(s || {}) };
  for (const k of Object.keys(DEFAULTS)) {
    const el = $(k);
    if (!el) continue;
    if (el.type === "checkbox") el.checked = !!settings[k];
    else el.value = settings[k];
  }
}
function readSettings() {
  for (const k of Object.keys(DEFAULTS)) {
    const el = $(k);
    if (el) settings[k] = el.type === "checkbox" ? el.checked : el.value;
  }
  chrome.storage.local.set({ settings });
  return { ...settings };
}
document.addEventListener("change", (e) => { if (e.target.id in DEFAULTS) readSettings(); });

// The Facebook prompt's "Don't show this again" is stored as promptOff.
async function loadPromptSetting() {
  const { promptOff } = await chrome.storage.local.get("promptOff");
  $("showPrompt").checked = !promptOff;
}
$("showPrompt").onchange = (e) => chrome.storage.local.set({ promptOff: !e.target.checked });

// ------------------------------------------------------------------ tab messaging
async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}
async function ensureContent(id) {
  try { await chrome.tabs.sendMessage(id, { cmd: "ping" }); }
  catch { await chrome.scripting.executeScript({ target: { tabId: id }, files: ["content.js"] }); }
}
async function ask(id, msg) {
  await ensureContent(id);
  return chrome.tabs.sendMessage(id, msg);
}

async function refreshPage() {
  if (batch.running) return;
  const t = await activeTab();
  tabId = t ? t.id : null;
  onFacebook = !!t && FB_RE.test(t.url || "");
  if (!t || !FB_RE.test(t.url || "") || t.status !== "complete") {
    if (!t || !FB_RE.test(t.url || "")) { pageInfo = null; running = false; }
    render();
    return;
  }
  try {
    pageInfo = await ask(t.id, { cmd: "detect" });
    running = (await ask(t.id, { cmd: "status" })).running;
  } catch { pageInfo = null; }
  render();
  checkAutoStart();
}

// "Yes, scrape it" on the Facebook prompt opens this panel and asks it to start.
async function checkAutoStart() {
  const { autoStart } = await chrome.storage.session.get("autoStart");
  if (autoStart == null || autoStart !== tabId || !pageInfo) return;
  await chrome.storage.session.remove("autoStart");
  if (!$("start").disabled) $("start").click();
}
chrome.tabs.onActivated.addListener(refreshPage);
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && (info.status === "complete" || info.url)) refreshPage(); });
setInterval(() => { if (!running && !batch.running) refreshPage(); }, 4000);

chrome.runtime.onMessage.addListener((msg, sender) => {
  const fromTab = sender.tab && sender.tab.id;
  if (msg.type === "progress") {
    if (batch.running ? fromTab === batch.tabId : fromTab === tabId) setStatus(msg.text);
  }
  if (msg.type === "done") {
    if (batch.waiter && fromTab === batch.tabId) { batch.waiter(msg); batch.waiter = null; return; }
    if (fromTab !== tabId) return;
    running = false;
    render();
    log(`${msg.kind === "posts" ? "Posts" : "Comments"}: ${msg.count ?? 0} saved (${msg.reason}).`);
    if (msg.reason === "blocked") warnBlocked();
  }
});

// ------------------------------------------------------------------ single run
$("start").onclick = async () => {
  if (!pageInfo || !tabId) return;
  showAlert("");
  const mode = pageInfo.type === "post" ? "comments" : "posts";
  try {
    const r = await ask(tabId, { cmd: "start", mode, opts: readSettings() });
    if (!r.ok) return log(r.error);
    running = true;
    render();
    log(`Started scraping ${mode}${pageInfo.name ? " on " + pageInfo.name : ""}.`);
  } catch (e) { log("Could not start: " + e.message); }
};

$("stop").onclick = async () => {
  batch.stop = true;
  for (const id of [tabId, batch.tabId]) {
    if (id != null) { try { await chrome.tabs.sendMessage(id, { cmd: "stop" }); } catch { /* tab gone */ } }
  }
  setStatus("Stopping…");
};

$("openFb").onclick = () => chrome.tabs.create({ url: "https://www.facebook.com/" });

$("sortNew").onclick = async () => {
  const t = await activeTab();
  const u = new URL(t.url);
  u.searchParams.set("sorting_setting", "CHRONOLOGICAL");
  await chrome.tabs.update(t.id, { url: u.toString() });
};

// ------------------------------------------------------------------ batch
function waitComplete(id, ms = 60000) {
  return new Promise((resolve) => {
    let timer;
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); };
    const listener = (tid, info) => { if (tid === id && info.status === "complete") done(); };
    timer = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(id).then((t) => { if (t.status === "complete") done(); }).catch(done);
  });
}
async function stoppableSleep(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && !batch.stop) await sleep(Math.min(1000, end - Date.now()));
}

$("batchStart").onclick = async () => {
  const s = readSettings();
  const all = await chrome.storage.local.get(null);
  const queue = Object.keys(all)
    .filter((k) => k.startsWith("p:"))
    .map((k) => all[k])
    .filter((p) => p.permalink && (+p.comments || 0) >= (+s.batchMinComments || 0))
    .filter((p) => !(s.batchSkipDone && all["d:" + p.key]))
    .slice(0, +s.batchMax > 0 ? +s.batchMax : undefined);
  if (!queue.length) return log("Batch: no posts to process. Scrape a feed first, or loosen the batch filters.");

  showAlert("");
  batch = { running: true, stop: false, waiter: null, tabId: null };
  render();
  log(`Batch started: ${queue.length} posts.`);
  const started = Date.now();
  let total = 0;

  try {
    const tab = await chrome.tabs.create({ url: queue[0].permalink, active: true });
    batch.tabId = tab.id;

    for (let i = 0; i < queue.length && !batch.stop; i++) {
      const p = queue[i];
      const left = s.maxMinutes > 0 ? s.maxMinutes - (Date.now() - started) / 6e4 : 0;
      if (s.maxMinutes > 0 && left <= 0) { log("Batch: time limit reached."); break; }

      setBatch(`Post ${i + 1} of ${queue.length}`);
      if (i > 0) { await chrome.tabs.update(tab.id, { url: p.permalink }); await sleep(500); }
      await waitComplete(tab.id);
      await sleep(3000);
      if (batch.stop) break;

      const done = new Promise((res) => (batch.waiter = res));
      const r = await ask(tab.id, {
        cmd: "start", mode: "comments", postId: p.post_id || p.key,
        opts: { ...s, maxMinutes: s.maxMinutes > 0 ? left : 0 },
      });
      if (!r.ok) { log(`Post ${i + 1}: ${r.error}`); continue; }

      const capMs = (s.maxMinutes > 0 ? Math.min(left, 20) : 20) * 6e4 + 30000;
      const res = await Promise.race([done, sleep(capMs).then(() => ({ reason: "timeout", count: 0 }))]);
      if (res.reason === "timeout") { try { await chrome.tabs.sendMessage(tab.id, { cmd: "stop" }); } catch { /* */ } }

      total += res.count || 0;
      log(`Post ${i + 1}/${queue.length}: ${res.count || 0} comments (${res.reason}).`);
      if (res.reason === "blocked") { warnBlocked(); break; }
      if (["all comments loaded", "max comments reached"].includes(res.reason)) {
        await chrome.storage.local.set({ ["d:" + p.key]: true });
      }
      if (res.reason === "stopped" || res.reason === "time limit reached") break;
      if (i < queue.length - 1) {
        const wait = rand(+s.batchPauseMin * 1000, Math.max(+s.batchPauseMin, +s.batchPauseMax) * 1000);
        setBatch(`Waiting ${Math.round(wait / 1000)}s before the next post…`);
        await stoppableSleep(wait);
      }
    }
  } catch (e) {
    log("Batch error: " + e.message);
  } finally {
    batch.running = false;
    batch.waiter = null;
    setBatch(`Batch finished: ${total} comments.`);
    log(`Batch finished: ${total} comments.`);
    render();
  }
};

// ------------------------------------------------------------------ data & export
async function getData() {
  const all = await chrome.storage.local.get(null);
  const posts = [], comments = [];
  let done = 0;
  for (const k in all) {
    if (k.startsWith("p:")) posts.push(all[k]);
    else if (k.startsWith("c:")) comments.push(all[k]);
    else if (k.startsWith("d:")) done++;
  }
  posts.sort((a, b) => (b.time_iso || b.scraped_at).localeCompare(a.time_iso || a.scraped_at));
  comments.sort((a, b) => a.post_id.localeCompare(b.post_id) || (a.position || 0) - (b.position || 0));
  return { posts, comments, done };
}

async function refreshCounts() {
  const { posts, comments, done } = await getData();
  $("nPosts").textContent = posts.length;
  $("nComments").textContent = comments.length;
  $("nDone").textContent = done;
}
let countTimer = null;
chrome.storage.onChanged.addListener((c, area) => {
  if (area === "local" && c.promptOff) loadPromptSetting();
  if (area !== "local" || countTimer) return;
  countTimer = setTimeout(() => { countTimer = null; refreshCounts(); }, 1000);
});

function csvCell(v) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCSV(rows, cols) {
  return "﻿" + [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
}
function stamp() {
  const d = new Date(), p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}
function download(content, name, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  log(`Downloaded ${name}`);
}

$("expPostsCsv").onclick = async () => {
  const { posts } = await getData();
  if (!posts.length) return log("No posts to export.");
  download(toCSV(posts, POST_COLS), `posts_${stamp()}.csv`, "text/csv;charset=utf-8");
};
$("expCommentsCsv").onclick = async () => {
  const { comments } = await getData();
  if (!comments.length) return log("No comments to export.");
  download(toCSV(comments, COMMENT_COLS), `comments_${stamp()}.csv`, "text/csv;charset=utf-8");
};
$("expJson").onclick = async () => {
  const { posts, comments } = await getData();
  if (!posts.length && !comments.length) return log("Nothing to export.");
  const pick = (r, cols) => Object.fromEntries(cols.map((c) => [c, r[c] ?? ""]));
  const out = {
    exported_at: new Date().toISOString(),
    posts: posts.map((r) => pick(r, POST_COLS)),
    comments: comments.map((r) => pick(r, COMMENT_COLS)),
  };
  download(JSON.stringify(out, null, 2), `feedharvest_${stamp()}.json`, "application/json");
};
$("clear").onclick = async () => {
  if (!confirm("Delete all collected posts and comments? Settings are kept.")) return;
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => /^[pcd]:/.test(k)));
  log("Cleared all collected data.");
  refreshCounts();
};

// ------------------------------------------------------------------ init
loadPromptSetting();
loadSettings().then(() => { refreshPage(); refreshCounts(); });
