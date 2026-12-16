import { firebaseConfig } from "./config.js";
const V = "13.5.1", G = `https://www.gstatic.com/firebasejs/${V}/`;
const view = document.getElementById("view"), nav = document.getElementById("nav");

// ── helpers ──
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else if (k in n && k !== "list") n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return n;
}
const card = (h, ...k) => el("div", { class: "card" }, h && el("h2", {}, h), ...k);
const field = (l, i) => el("div", {}, el("label", {}, l), i);
function toast(t) { const m = el("div", { class: "msg", role: "status" }, t); document.body.append(m); setTimeout(() => m.remove(), 3500); }
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const addMonths = (iso, n) => { const [y, m, d] = iso.split("-").map(Number), last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate(); return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10); };
const inr = (p) => "₹" + (p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const day = (iso) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const sum = (l) => l.reduce((a, e) => a + e.amount_paise, 0);
const title = (e) => e.name || e.note || e.category;
const paise = (t) => { const n = Number(String(t).replace(/,/g, "").trim()); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0; };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2));
const clean = (o) => JSON.parse(JSON.stringify(o));

if (!firebaseConfig) {
  view.replaceChildren(card("Almost ready", "This app is waiting for its Firebase setup. Follow the steps sent in your Claude thread."));
  document.getElementById("net").textContent = "Setup needed";
  throw new Error("no config");
}

const [{ initializeApp }, A, F] = await Promise.all([import(G + "firebase-app.js"), import(G + "firebase-auth.js"), import(G + "firebase-firestore.js")]);
// On our own domain the sign-in helper is served from /__/auth/, so iPhone home-screen sign-in works.
const app = initializeApp(location.hostname.endsWith(".github.io") ? { ...firebaseConfig, authDomain: location.hostname } : firebaseConfig);
const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
const auth = A.getAuth(app);
let db;
try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
catch { db = F.getFirestore(app); }

let diary = null, members = [], user = null, data = { entries: [], checkins: {} }, stored = {}, loaded = false, waiting = false, tab = "home", unsub = [];
const live = () => data.entries.filter((e) => !e.deleted);

function badge() {
  const b = document.getElementById("net");
  const on = navigator.onLine;
  b.className = on && !waiting ? "ok" : "";
  b.textContent = !user ? "" : waiting ? (on ? "Saving…" : "Offline · will sync") : on ? "Online · synced" : "Offline · saved on phone";
}
addEventListener("online", badge); addEventListener("offline", badge);

function save() {
  const months = {};
  for (const e of data.entries) (months[e.entry_date.slice(0, 7)] ||= []).push(e);
  for (const k of new Set([...Object.keys(months), ...Object.keys(stored)])) {
    const entries = months[k] || [], t = JSON.stringify(entries);
    if (t !== (stored[k] ?? "[]")) { stored[k] = t; F.setDoc(F.doc(db, "diaries", diary, "months", k), { entries: clean(entries) }).catch(() => toast("Could not save. Please check sign-in.")); }
  }
  return true;
}

// ── sign in ──
A.getRedirectResult(auth).catch((e) => toast("Sign-in failed: " + (e.code || e.message)));
function signInView() {
  nav.hidden = true; document.querySelector(".fab")?.remove();
  view.replaceChildren(el("div", { class: "card center" },
    el("h2", {}, "Sign in to see your diary"),
    el("p", { class: "muted" }, "Use your Google account. Your records sync to every phone where you sign in, and stay readable offline."),
    el("button", { class: "main", onclick: async () => {
      const p = new A.GoogleAuthProvider();
      if (standalone) return A.signInWithRedirect(auth, p);
      try { await A.signInWithPopup(auth, p); }
      catch (e) { if (/popup|cancelled|operation-not-supported/.test(e.code || "")) A.signInWithRedirect(auth, p); else toast("Sign-in failed: " + (e.code || e.message)); }
    } }, "Sign in with Google")));
}
A.onAuthStateChanged(auth, (u) => {
  unsub.forEach((f) => f()); unsub = []; user = u; loaded = false; data = { entries: [], checkins: {} }; stored = {};
  badge();
  if (!u) return signInView();
  view.replaceChildren(card(null, "Loading your records…"));
  openDiary(u).catch((e) => view.replaceChildren(card("Could not open your diary", String(e.code || e.message))));
});

// One shared diary per family: every Google email in "members" sees and edits the same records.
async function openDiary(u) {
  const email = u.email.toLowerCase(), key = "mfd-diary-" + u.uid;
  try { diary = localStorage.getItem(key); } catch {}
  if (!diary) {
    const q = await F.getDocs(F.query(F.collection(db, "diaries"), F.where("members", "array-contains", email)));
    const d = q.docs.find((x) => x.data().owner !== u.uid) || q.docs[0];
    if (d) diary = d.id;
    else { await F.setDoc(F.doc(db, "diaries", u.uid), { owner: u.uid, members: [email] }); diary = u.uid; }
    try { localStorage.setItem(key, diary); } catch {}
  }
  unsub.push(F.onSnapshot(F.doc(db, "diaries", diary), (d) => { members = d.data()?.members || []; }, (e) => {
    if (e.code === "permission-denied") { try { localStorage.removeItem(key); } catch {} toast("You were removed from this diary. Reopen the app."); }
  }));
  unsub.push(F.onSnapshot(F.collection(db, "diaries", diary, "months"), { includeMetadataChanges: true }, (q) => {
    waiting = q.metadata.hasPendingWrites; badge();
    if (q.metadata.hasPendingWrites && loaded) return;
    const list = []; stored = {};
    for (const d of q.docs) { const es = d.data().entries || []; stored[d.id] = JSON.stringify(es); list.push(...es); }
    data.entries = list; loaded = true; redraw();
  }, (e) => toast("Could not read records: " + e.code)));
  unsub.push(F.onSnapshot(F.collection(db, "diaries", diary, "checkins"), (q) => {
    data.checkins = Object.fromEntries(q.docs.map((d) => [d.id, d.data()]));
  }));
}

function redraw() { const a = document.activeElement; if (!a || !/INPUT|TEXTAREA|SELECT/.test(a.tagName)) render(); }

// ── screens ──
const svg = (d) => { const n = document.createElementNS("http://www.w3.org/2000/svg", "svg"); n.setAttribute("viewBox", "0 0 24 24"); n.setAttribute("fill", "none"); n.setAttribute("stroke", "currentColor"); n.setAttribute("stroke-width", "1.9"); n.setAttribute("stroke-linecap", "round"); n.setAttribute("stroke-linejoin", "round"); n.innerHTML = d; return n; };
const ICON = { home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>', diary: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>', voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>', insights: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>' };
const TABS = [["home", "Home"], ["diary", "History"], ["voice", "Voice"], ["insights", "Insights"], ["more", "More"]];
const TITLES = { home: "This month", diary: "History", voice: "Voice entry", insights: "Insights", more: "More", tips: "Advice", checkin: "Weekly check-in", add: "Add entry", settings: "Account & backup" };
let back = "home";
document.getElementById("back").addEventListener("click", () => go(back));
function go(t) { if (!TABS.some(([id]) => id === t)) back = TABS.some(([id]) => id === tab) ? tab : back; tab = t; render(); scrollTo(0, 0); }
function render() {
  if (!user || !loaded) return;
  nav.hidden = false;
  const main = TABS.some(([id]) => id === tab);
  document.getElementById("ttl").textContent = TITLES[tab];
  document.getElementById("back").hidden = main;
  nav.replaceChildren(...TABS.map(([id, l]) => el("button", { class: id === tab || (!main && id === back) ? "on" : "", onclick: () => go(id) }, svg(ICON[id]), l)));
  if (!document.querySelector(".fab")) document.body.append(el("button", { class: "fab", "aria-label": "Add entry", onclick: () => go("add") }, "+"));
  document.querySelector(".fab").hidden = tab === "add" || tab === "checkin" || tab === "settings";
  view.replaceChildren(el("div", { class: "screen" }, { home, diary: historyTab, insights, more, add, voice, tips, checkin, settings }[tab]()));
}

function markPaid(e) {
  const sched = e.entry_date; e.status = "paid"; e.entry_date = today();
  const nid = "next:" + e.id;
  if (e.repeat_months && !data.entries.some((x) => x.external_id === nid)) data.entries.push({ ...e, id: uid(), external_id: nid, status: "upcoming", entry_date: addMonths(sched, e.repeat_months) });
  save(); toast("Saved"); render();
}

function home() {
  if (!live().length) return card("No records yet", "Tap + to add, or go to More → Import to bring your old records.");
  const month = today().slice(0, 7);
  const paid = live().filter((e) => e.status === "paid" && e.entry_date.startsWith(month));
  const out = paid.filter((e) => e.direction === "out"), inc = paid.filter((e) => e.direction === "in");
  const up = live().filter((e) => e.status === "upcoming").sort((a, b) => a.entry_date.localeCompare(b.entry_date));
  const lent = live().filter((e) => e.status === "lent");
  const cats = Object.entries(out.reduce((m, e) => ((m[e.category] = (m[e.category] || 0) + e.amount_paise), m), {})).sort((a, b) => b[1] - a[1]);
  const stat = (l, v) => el("div", { class: "card" }, el("div", { class: "muted" }, l), el("div", { class: "big" }, inr(v)));
  const t = today(), wk = new Date(Date.parse(t + "T00:00:00Z") + 7 * 864e5).toISOString().slice(0, 10);
  const soon = up.filter((e) => e.direction === "out" && e.entry_date <= wk), late = up.filter((e) => e.direction === "out" && e.entry_date < t);
  const items = [soon.length && `Next 7 days: ${inr(sum(soon))} to pay in ${soon.length} payment(s).`, late.length && `${late.length} payment(s) past their date: ${inr(sum(late))}. Mark them Paid if done.`,
    lent.length && `Lent or borrowed and still open: ${lent.length} (${inr(sum(lent))}).`].filter(Boolean);
  return el("div", {},
    card("What to do now", items.length ? el("ul", {}, items.map((x) => el("li", {}, x))) : "Nothing needs attention."),
    el("div", { class: "grid", style: "margin-top:12px" }, stat("Spent this month", sum(out)), stat("Received this month", sum(inc)), stat("Still to pay", sum(up.filter((e) => e.direction === "out")))),
    flowChart(),
    card("Upcoming", up.length ? up.map((e) => el("div", { class: "row" },
      el("div", {}, title(e), el("div", { class: "muted" }, day(e.entry_date) + (e.direction === "in" ? " · expected income" : e.entry_date < today() ? " · overdue" : ""))),
      el("span", { class: "amt" }, inr(e.amount_paise)),
      el("button", { onclick: () => markPaid(e) }, e.direction === "in" ? "Received" : "Paid"))) : "No upcoming payments."),
    lent.length ? card("Lent / borrowed, still open", lent.map((e) => el("div", { class: "row" }, el("div", {}, title(e), el("div", { class: "muted" }, day(e.entry_date))), el("span", { class: "amt" }, inr(e.amount_paise))))) : null,
    card("Where this month's money went", cats.length ? cats.map(([c, v]) => el("div", {},
      el("div", { class: "line" }, el("span", {}, c), el("span", { class: "amt" }, inr(v))),
      el("div", { class: "bar", style: `width:${(v / cats[0][1]) * 100}%` }))) : "No spending recorded this month."));
}

function historyTab() {
  const list = el("div", {}), search = el("input", { type: "search", placeholder: "Search name, category or date…" });
  let limit = 100;
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const rows = live().filter((e) => !q || [e.name, e.note, e.category, e.entry_date, e.account].join(" ").toLowerCase().includes(q)).sort((a, b) => b.entry_date.localeCompare(a.entry_date));
    list.replaceChildren(...rows.slice(0, limit).map((e) => el("div", { class: "row" },
      el("div", {}, title(e), el("div", { class: "muted" }, [day(e.entry_date), e.category, e.account, e.status !== "paid" && e.status].filter(Boolean).join(" · "))),
      el("span", { class: "amt " + (e.direction === "in" ? "in" : "") }, (e.direction === "in" ? "+" : "−") + inr(e.amount_paise)),
      el("button", { "aria-label": "Remove", onclick: (ev) => { const b = ev.currentTarget; if (b.textContent === "✕") { b.textContent = "Remove?"; return; } e.deleted = true; save(); draw(); } }, "✕"))));
    if (rows.length > limit) list.append(el("button", { onclick: () => { limit += 200; draw(); } }, `Show more (${rows.length - limit})`));
    if (!rows.length) list.append("No entries.");
  };
  search.addEventListener("input", draw); draw();
  return card(null, search, list);
}

function add() {
  const sel = (...o) => el("select", {}, o.map(([v, l]) => el("option", { value: v }, l)));
  const dir = sel(["out", "Spending"], ["in", "Income"]), status = sel(["paid", "Already happened"], ["upcoming", "Upcoming"], ["lent", "Lent / borrowed"]);
  const amount = el("input", { inputMode: "decimal", placeholder: "0" }), date = el("input", { type: "date", value: today() });
  const category = el("input", { list: "cats" }), account = el("input", { value: "Daily" }), name = el("input", { placeholder: "e.g. Petrol, Biryani, EMI" });
  const repeat = el("input", { type: "checkbox" });
  setTimeout(() => amount.focus(), 50);
  return el("form", { class: "card", onsubmit: (ev) => {
    ev.preventDefault();
    if (!paise(amount.value)) return toast("Enter the amount.");
    data.entries.push({ id: uid(), entry_date: date.value || today(), amount_paise: paise(amount.value), direction: dir.value, status: status.value,
      category: category.value.trim() || "Other", name: name.value.trim() || null, note: null, account: account.value.trim() || null, repeat_months: repeat.checked ? 1 : null, source: "manual" });
    save(); toast("Saved"); tab = "home"; render();
  } }, el("h2", {}, "Add entry"),
    field("Amount (₹)", amount), field("Description", name), field("Category", category),
    el("datalist", { id: "cats" }, [...new Set(live().map((e) => e.category))].sort().map((c) => el("option", { value: c }))),
    field("Type", dir), field("When", status), field("Date", date), field("Paid from / received in", account),
    el("label", {}, repeat, " Repeats every month"),
    el("div", { style: "margin-top:12px" }, el("button", { class: "main" }, "Save")));
}

// ── plus / minus graphs ──
const mLabel = (m) => new Date(m + "-01T00:00:00").toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
function flowChart() {
  const paid = live().filter((e) => e.status === "paid"), now = today().slice(0, 7);
  const ms = [...new Set(paid.map((e) => e.entry_date.slice(0, 7)))].filter((m) => m <= now).sort().slice(-6);
  if (!ms.length) return null;
  const tot = (m, d) => sum(paid.filter((e) => e.direction === d && e.entry_date.startsWith(m)));
  const max = Math.max(1, ...ms.flatMap((m) => [tot(m, "in"), tot(m, "out")]));
  const bar = (label, v, cls) => el("div", { class: "duo" }, el("span", { class: "muted" }, label),
    el("div", { class: "track" }, el("div", { class: "bar " + cls, style: `width:${Math.max(1, (v / max) * 100)}%` })), el("span", { class: "amt" }, inr(v)));
  return card("Plus or minus, month by month", el("div", { class: "muted" }, "Green = money in, red = money out. The number on the right is what was left (+) or overspent (−)."),
    ms.slice().reverse().map((m) => { const i = tot(m, "in"), o = tot(m, "out"), n = i - o;
      return el("div", { class: "fl" }, el("div", { class: "line" }, el("b", {}, mLabel(m) + (m === now ? " (so far)" : "")),
        el("span", { class: "amt " + (n >= 0 ? "in" : "neg") }, (n >= 0 ? "+ " : "− ") + inr(Math.abs(n)))),
        bar("In", i, "ib"), bar("Out", o, "ob")); }));
}
function catChart(dir) {
  const from = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const list = live().filter((e) => e.status === "paid" && e.direction === dir && e.entry_date >= from);
  const cats = Object.entries(list.reduce((m, e) => ((m[e.category] = (m[e.category] || 0) + e.amount_paise), m), {})).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const total = sum(list) || 1;
  return card(dir === "in" ? "Plus: where money came from (last 3 months)" : "Minus: where money went (last 3 months)",
    cats.length ? cats.map(([c, v]) => el("div", {}, el("div", { class: "line" }, el("span", {}, c), el("span", { class: "amt" }, `${inr(v)} · ${Math.round((v / total) * 100)}%`)),
      el("div", { class: "track" }, el("div", { class: "bar " + (dir === "in" ? "ib" : "ob"), style: `width:${(v / cats[0][1]) * 100}%` })))) : "Nothing recorded.");
}

function insights() {
  const paid = live().filter((e) => e.status === "paid");
  if (!paid.length) return card(null, "Nothing to show yet.");
  const months = [...new Set(paid.map((e) => e.entry_date.slice(0, 7)))].filter((m) => m <= today().slice(0, 7)).sort().slice(-7);
  const tot = (m, d) => sum(paid.filter((e) => e.direction === d && e.entry_date.startsWith(m)));
  const mn = (m) => new Date(m + "-01T00:00:00").toLocaleDateString("en-IN", { month: "short", year: "numeric" });
  const max = Math.max(1, ...months.map((m) => tot(m, "out")));
  const fixed = live().filter((e) => e.status === "upcoming" && e.direction === "out" && e.repeat_months);
  const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const row = (a, b, c) => el("div", { class: "row" }, el("div", {}, a, c && el("div", { class: "muted" }, c)), el("span", { class: "amt" }, b));
  return el("div", {}, catChart("in"), catChart("out"),
    card("Month by month", months.slice().reverse().map((m) => el("div", {},
      el("div", { class: "line" }, el("span", {}, mn(m)), el("span", { class: "amt" }, `${inr(tot(m, "out"))} out · ${inr(tot(m, "in"))} in`)),
      el("div", { class: "bar", style: `width:${(tot(m, "out") / max) * 100}%` })))),
    card("Repeating payments", fixed.length ? [row("About this much every month", inr(fixed.reduce((a, e) => a + e.amount_paise / e.repeat_months, 0))), ...fixed.map((e) => row(title(e), inr(e.amount_paise), e.repeat_months === 1 ? "monthly" : `every ${e.repeat_months} months`))] : "None marked as repeating."),
    card("Biggest payments, last 90 days", paid.filter((e) => e.direction === "out" && e.entry_date >= since).sort((a, b) => b.amount_paise - a.amount_paise).slice(0, 8).map((e) => row(title(e), inr(e.amount_paise), `${day(e.entry_date)} · ${e.category}`))));
}

function importBackup(text) {
  let b; try { b = JSON.parse(text); } catch { return toast("That is not a backup. Copy it again."); }
  const have = new Set(data.entries.map((e) => e.id));
  const fresh = (b.entries || []).filter((e) => e && e.id && e.entry_date && !have.has(e.id));
  data.entries.push(...fresh.map(clean));
  if (fresh.length) save();
  let c = 0;
  for (const [w, v] of Object.entries(b.checkins || {})) if (!data.checkins[w]) { F.setDoc(F.doc(db, "diaries", diary, "checkins", w), clean(v)); c++; }
  toast(`Added ${fresh.length} records${c ? ` and ${c} check-ins` : ""}. ${(b.entries || []).length - fresh.length} were already here.`);
  tab = "home"; render();
}

function more() {
  const item = (t, l) => el("button", { onclick: () => go(t) }, l);
  return el("div", {}, el("div", { class: "list" }, item("add", "Add entry"), item("tips", "Advice: what to do now"), item("checkin", "Weekly check-in")),
    el("div", { class: "list" }, item("settings", "Account, sharing & backup")));
}
function settings() {
  const box = el("textarea", { rows: 4, placeholder: "Paste the backup here" });
  const backup = () => JSON.stringify({ entries: data.entries, checkins: data.checkins });
  return el("div", {},
    card("Account", el("div", {}, user.email), el("div", { style: "margin-top:8px" }, el("button", { onclick: () => A.signOut(auth) }, "Sign out"))),
    card("Shared with", el("p", { class: "muted" }, "Everyone here sees and edits the same diary. Add the Google email of the second person; they open the app and sign in."),
      members.map((m) => el("div", { class: "row" }, el("div", {}, m + (m === user.email.toLowerCase() ? " (you)" : "")),
        m !== user.email.toLowerCase() && el("button", { onclick: (ev) => { if (ev.currentTarget.textContent !== "Remove?") { ev.currentTarget.textContent = "Remove?"; return; }
          F.updateDoc(F.doc(db, "diaries", diary), { members: F.arrayRemove(m) }).then(() => { toast("Removed"); render(); }); } }, "Remove"))),
      (() => { const inp = el("input", { type: "email", placeholder: "their.name@gmail.com", autocapitalize: "none" });
        return el("div", { class: "row" }, el("div", {}, inp), el("button", { class: "main", onclick: () => {
          const m = inp.value.trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m)) return toast("Enter a valid email.");
          F.updateDoc(F.doc(db, "diaries", diary), { members: F.arrayUnion(m) }).then(() => { toast("Added. They can sign in now."); members = [...new Set([...members, m])]; render(); }).catch((e) => toast("Could not add: " + e.code)); } }, "Add")); })()),
    card("Import records", el("p", { class: "muted" }, "Paste a backup copied from your old My Money page. Records already here are skipped, so nothing is added twice."), box,
      el("div", { style: "margin-top:8px" }, el("button", { class: "main", onclick: () => importBackup(box.value) }, "Import"))),
    card("Backup", el("p", { class: "muted" }, `${live().length} records. Keep a copy somewhere safe now and then.`),
      el("button", { onclick: async () => { try { await navigator.clipboard.writeText(backup()); toast("Backup copied"); } catch { toast("Could not copy"); } } }, "Copy backup"), " ",
      el("button", { onclick: () => { const a = el("a", { href: URL.createObjectURL(new Blob([backup()], { type: "application/json" })), download: `finance-diary-${today()}.json` }); a.click(); } }, "Download file")),
    card("Install", el("p", { class: "muted" }, "Android Chrome: ⋮ menu → Install app (or Add to Home screen). iPhone Safari: Share → Add to Home Screen.")));
}

// ── weekly check-in ──
const weekOf = (iso) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
function checkin() {
  const week = weekOf(today()), current = data.checkins[week];
  const last = current || data.checkins[Object.keys(data.checkins).sort().pop()];
  const rows = el("div", {});
  const addSource = (s = { name: "", amount_paise: null }) => {
    const row = el("div", { class: "row" },
      el("div", {}, el("input", { class: "src", placeholder: "Source (bank, cash, chitti, gold…)", value: s.name })),
      el("input", { class: "amtin", style: "width:120px", inputMode: "decimal", placeholder: "₹", value: s.amount_paise ? s.amount_paise / 100 : "" }),
      el("button", { type: "button", onclick: () => row.remove() }, "✕"));
    rows.append(row);
  };
  (last?.sources?.length ? last.sources : ["Cash", "Bank account", "UPI wallet"].map((name) => ({ name }))).forEach(addSource);
  const box = (v) => el("textarea", { rows: 2, value: v || "" });
  const income = box(current?.income), missed = box(current?.missed), plan = box(current?.plan);
  const saved = el("input", { inputMode: "decimal", value: current?.saved_paise ? current.saved_paise / 100 : "" });
  const past = Object.keys(data.checkins).sort().reverse();
  return el("div", {},
    el("form", { class: "card", onsubmit: (ev) => {
      ev.preventDefault();
      const v = { sources: [...rows.children].map((r) => ({ name: r.querySelector(".src").value.trim(), amount_paise: paise(r.querySelector(".amtin").value) || null })).filter((s) => s.name),
        income: income.value, missed: missed.value, saved_paise: paise(saved.value) || null, plan: plan.value };
      data.checkins[week] = v;
      F.setDoc(F.doc(db, "diaries", diary, "checkins", week), clean(v)).catch(() => toast("Could not save check-in."));
      toast("Check-in saved"); tab = "home"; render();
    } },
      el("h2", {}, "Week of " + day(week)),
      el("label", {}, "What money do you have now, and where? Include money you have lent."), rows,
      el("button", { type: "button", onclick: () => addSource() }, "Add a source"),
      field("What came in this week, and from whom?", income),
      field("Any spending you have not recorded yet?", missed),
      field("How much did you put aside this week? (₹)", saved),
      field("Any big payment or plan coming up?", plan),
      el("div", { style: "margin-top:12px" }, el("button", { class: "main" }, "Save check-in"))),
    past.length ? card("Past check-ins", past.map((w) => el("div", { class: "row" }, el("div", {}, "Week of " + day(w)),
      el("span", { class: "muted" }, `Have ${inr(sum((data.checkins[w].sources || []).map((s) => ({ amount_paise: s.amount_paise || 0 }))))} · saved ${inr(data.checkins[w].saved_paise || 0)}`)))) : null);
}

// ── spoken entries (Telugu, English or mixed) ──
const NUM = {};
const words = (v, list) => list.split(" ").forEach((w) => (NUM[w] = v));
[[1,"ఒకటి okati one"],[2,"రెండు rendu two"],[3,"మూడు moodu mudu three"],[4,"నాలుగు nalugu four"],[5,"ఐదు అయిదు aidu ayidu five"],[6,"ఆరు aaru six"],[7,"ఏడు edu seven"],[8,"ఎనిమిది enimidi eight"],[9,"తొమ్మిది tommidi nine"],[10,"పది padi ten"],[11,"పదకొండు padakondu eleven"],[12,"పన్నెండు pannendu twelve"],[13,"పదమూడు padamudu thirteen"],[14,"పద్నాలుగు padnalugu fourteen"],[15,"పదిహేను padihenu fifteen"],[16,"పదహారు padaharu sixteen"],[17,"పదిహేడు padihedu seventeen"],[18,"పద్దెనిమిది paddenimidi eighteen"],[19,"పంతొమ్మిది pantommidi nineteen"],[20,"ఇరవై iravai twenty"],[30,"ముప్పై muppai thirty"],[40,"నలభై nalabhai forty"],[50,"యాభై yabhai fifty"],[60,"అరవై aravai sixty"],[70,"డెబ్బై debbai seventy"],[80,"ఎనభై enabhai eighty"],[90,"తొంభై tombhai ninety"]].forEach(([v, l]) => words(v, l));
const MULT = {};
[[100,"వంద వందలు వందల వందలకి నూరు నూట vanda vandalu vandala nooru hundred"],[1000,"వెయ్యి వేలు వేల వేయి veyyi velu vela thousand"],[100000,"లక్ష లక్షలు లక్షల laksha lakshalu lakh lakhs"]].forEach(([v, l]) => l.split(" ").forEach((w) => (MULT[w] = v)));
["రెండొందలు","మూడొందలు","నాలుగొందలు","ఐదొందలు","ఆరొందలు","ఏడొందలు"].forEach((w, i) => (NUM[w] = (i + 2) * 100));
const QUANTITY = /^(kg|kgs|కేజీ|కేజీలు|కిలో|కిలోలు|litre|litres|liter|లీటర్|లీటర్లు|km|కిలోమీటర్లు|మంది|members|టికెట్లు|tickets)$/;
const UNCLEAR_DATE = /(january|february|march|april|june|july|august|september|october|november|december|జనవరి|ఫిబ్రవరి|మార్చి|ఏప్రిల్|జూన్|జూలై|ఆగస్టు|సెప్టెంబర్|అక్టోబర్|నవంబర్|డిసెంబర్|తారీఖు|tariku|tarikhu|last week|last month|పోయిన వారం|పోయిన నెల|monday|tuesday|wednesday|thursday|friday|saturday|sunday|సోమవారం|మంగళవారం|బుధవారం|గురువారం|శుక్రవారం|శనివారం|ఆదివారం|\d+\s*(st|nd|rd|th)\b)/i;
const KEYWORDS = [["petrol","petrol పెట్రోల్ diesel డీజిల్ fuel"],["grocer","grocery groceries కిరాణా kirana కూరగాయలు vegetables పాలు milk బియ్యం rice సామాన్లు"],["din","lunch dinner breakfast tiffin టిఫిన్ భోజనం biryani బిర్యానీ tea టీ coffee కాఫీ swiggy zomato food hotel హోటల్"],["travel","auto ఆటో bus బస్ cab uber ola train ట్రైన్ metro ticket టికెట్"],["shop","shopping షాపింగ్ dress బట్టలు clothes amazon flipkart"],["entertain","movie సినిమా netflix"],["rent","rent అద్దె రెంట్"],["salary","salary జీతం jeetham"],["bill","bill బిల్ recharge రీచార్జ్ current కరెంట్ wifi"],["health","medicine మందులు doctor డాక్టర్ hospital"]];
function amountsIn(text) {
  const tokens = text.toLowerCase().split(/[\s!?:;()₹/\-–]+/).filter(Boolean);
  const found = [];
  let total = 0, cur = 0, open = false, last = "";
  const close = (next) => { if (open && !QUANTITY.test(next || "")) found.push(total + cur); total = cur = 0; open = false; last = ""; };
  for (let t of tokens) {
    t = t.replace(/\.+$/, "");
    const digits = /^(?:rs\.?)?(\d[\d,]*(?:\.\d+)?)(k)?(.*)$/.exec(t);
    const value = digits ? Number(digits[1].replace(/,/g, "")) * (digits[2] && !digits[3] ? 1000 : 1) : NUM[t];
    if (digits && /^(st|nd|rd|th|kg|km|l)$/.test(digits[3])) { close(); continue; }
    if (MULT[t]) {
      if (MULT[t] >= 1000) { total += (cur || 1) * MULT[t]; cur = 0; } else cur = (cur || 1) * 100;
      open = true; last = "mult";
    } else if (value !== undefined) {
      const joins = open && (last === "mult" || (last === "tens" && value < 10));
      if (open && !joins) close(t);
      cur += value; open = true; last = value >= 20 && value < 100 && value % 10 === 0 ? "tens" : "num";
    } else close(t);
  }
  close();
  return found;
}
function categoryFor(phrase, history) {
  const low = phrase.toLowerCase(), has = (w) => w.length > 2 && low.includes(w.toLowerCase());
  const cats = [...new Set(history.map((e) => e.category))];
  const said = cats.find(has);
  if (said) return said;
  const same = [...history].reverse().find((e) => e.name && has(e.name));
  if (same) return same.category;
  const tokens = new Set(low.split(/[\s,.!?]+/));
  const hit = KEYWORDS.find(([, list]) => list.split(" ").some((w) => tokens.has(w)));
  if (!hit) return "Other";
  return cats.find((c) => c.toLowerCase().includes(hit[0])) || hit[0].replace("grocer", "groceries").replace("din", "dining").replace("shop", "shopping").replace("entertain", "entertainment").replace(/^./, (c) => c.toUpperCase());
}
function parseSpoken(text, now, history) {
  const back = (n) => new Date(Date.parse(now + "T00:00:00Z") - n * 86400000).toISOString().slice(0, 10);
  let date = now;
  return text.split(/\n|;|\.(?!\d)|,(?!\d{2,3}(?!\d))|\s+(?:and|then|mariyu|inka|మరియు|ఇంకా|అలాగే|తర్వాత)\s+/i).map((p) => p.trim()).filter(Boolean).map((phrase) => {
    if (/(మొన్న|monna|day before yesterday)/i.test(phrase)) date = back(2);
    else if (/(నిన్న|ninna|yesterday)/i.test(phrase)) date = back(1);
    else if (/(ఈరోజు|ఈ రోజు|ఇవాళ|today|ivala|eeroju)/i.test(phrase)) date = now;
    const unsureDate = UNCLEAR_DATE.test(phrase);
    const amounts = amountsIn(phrase).filter((n) => n > 0);
    if (!amounts.length && !/[^\s]{3,}/.test(phrase.replace(/(మొన్న|నిన్న|ఈరోజు|ఇవాళ|yesterday|today|ninna|monna)/gi, ""))) return null;
    return { phrase, entry_date: unsureDate ? "" : date,
      amount_paise: amounts.length === 1 && !/న్నర/.test(phrase) ? Math.round(amounts[0] * 100) : 0,
      direction: /(salary|జీతం|jeetham|received|వచ్చింది|వచ్చాయి|vachindi|vachayi)/i.test(phrase) ? "in" : "out",
      category: categoryFor(phrase, history) };
  }).filter(Boolean);
}
function voice() {
  const text = el("textarea", { rows: 4, placeholder: "ఉదా: నిన్న పెట్రోల్ 500, lunch 250 and auto వంద రూపాయలు" });
  const review = el("div", {});
  const read = () => {
    const rows = parseSpoken(text.value, today(), live());
    if (!rows.length) return review.replaceChildren(card(null, "Nothing to add. Say or type what you spent, with the amount."));
    const drafts = rows.map((r) => {
      const d = { removed: false, phrase: r.phrase };
      d.amount = el("input", { inputMode: "decimal", value: r.amount_paise ? r.amount_paise / 100 : "", placeholder: "Amount?" });
      d.date = el("input", { type: "date", value: r.entry_date });
      d.category = el("input", { value: r.category });
      d.direction = el("select", {}, el("option", { value: "out" }, "Spending"), el("option", { value: "in" }, "Income"));
      d.direction.value = r.direction;
      const twin = r.amount_paise && live().find((e) => e.entry_date === r.entry_date && e.amount_paise === r.amount_paise && e.direction === r.direction);
      d.node = el("div", { class: "card" }, el("div", { class: "muted" }, "“" + r.phrase + "”"),
        (!r.amount_paise || !r.entry_date) && el("div", { class: "warn" }, `Not clear: ${[!r.amount_paise && "amount", !r.entry_date && "date"].filter(Boolean).join(" and ")}. Please fill in.`),
        twin && el("div", { class: "warn" }, `Already recorded on that day: ${title(twin)} ${inr(twin.amount_paise)}. Remove this if it is the same.`),
        field("Amount (₹)", d.amount), field("Date", d.date), field("Category", d.category), field("Type", d.direction),
        el("button", { type: "button", onclick: () => { d.removed = true; d.node.remove(); } }, "Remove"));
      return d;
    });
    review.replaceChildren(...drafts.map((d) => d.node), el("button", { class: "main", onclick: () => {
      const keep = drafts.filter((d) => !d.removed);
      if (!keep.length) return toast("Nothing left to save.");
      if (keep.some((d) => !paise(d.amount.value) || !d.date.value)) return toast("Fill in every amount and date first.");
      data.entries.push(...keep.map((d) => ({ id: uid(), entry_date: d.date.value, amount_paise: paise(d.amount.value), direction: d.direction.value, status: "paid",
        category: d.category.value.trim() || "Other", name: d.phrase, note: null, account: "Daily", repeat_months: null, source: "manual" })));
      save(); toast(`Saved ${keep.length}`); tab = "home"; render();
    } }, "Save these entries"));
  };
  return el("div", {}, card("Say or type your spending",
    el("p", { class: "muted" }, "Tap the mic on your iPhone keyboard and speak in Telugu or English. Say several expenses in one go. Nothing is saved until you check and press Save."),
    text, el("div", { style: "margin-top:8px" }, el("button", { class: "main", onclick: read }, "Read entries"))), review);
}

// ── advice (works on the phone, from your own numbers) ──
function tips() {
  const t = today(), ahead = (n) => new Date(Date.parse(t + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  const up = live().filter((e) => e.status === "upcoming"), due = (n, d) => up.filter((e) => e.direction === d && e.entry_date <= ahead(n));
  const paid = live().filter((e) => e.status === "paid" && e.entry_date <= t);
  const months = [...new Set(paid.map((e) => e.entry_date.slice(0, 7)))].filter((m) => m < t.slice(0, 7)).sort().slice(-3);
  const avg = (d) => Math.round(sum(paid.filter((e) => e.direction === d && months.includes(e.entry_date.slice(0, 7)))) / (months.length || 1));
  const fixed = Math.round(up.filter((e) => e.direction === "out" && e.repeat_months).reduce((a, e) => a + e.amount_paise / e.repeat_months, 0));
  const avgIn = avg("in"), avgOut = avg("out"), items = [];
  for (const n of [7, 30]) { const o = due(n, "out"), i = due(n, "in"); if (o.length) items.push(`Next ${n} days: ${inr(sum(o))} to pay in ${o.length} payment(s)` + (i.length ? `, ${inr(sum(i))} expected in.` : ", no income expected in the list.")); }
  const late = due(-1, "out"); if (late.length) items.push(`${late.length} payment(s) past their date: ${inr(sum(late))}. Mark them Paid if done.`);
  if (months.length) {
    items.push(`Last ${months.length} months: you spent about ${inr(avgOut)} and received about ${inr(avgIn)} a month.` + (avgOut > avgIn ? ` That is ${inr(avgOut - avgIn)} more going out than coming in. Record any missing income, or cut there first.` : ` About ${inr(avgIn - avgOut)} a month is left to save.`));
    if (fixed && avgIn) items.push(`Repeating payments are about ${inr(fixed)} a month, ${Math.round((fixed / avgIn) * 100)}% of that income.`);
    const cur = {}, before = {};
    for (const e of paid.filter((e) => e.direction === "out")) { const m = e.entry_date.slice(0, 7); if (m === t.slice(0, 7)) cur[e.category] = (cur[e.category] || 0) + e.amount_paise; else if (months.includes(m)) before[e.category] = (before[e.category] || 0) + e.amount_paise / months.length; }
    const high = Object.entries(cur).filter(([c, v]) => v > (before[c] || 0) * 1.2 && v - (before[c] || 0) > 50000).sort((a, b) => (b[1] - (before[b[0]] || 0)) - (a[1] - (before[a[0]] || 0))).slice(0, 3);
    for (const [c, v] of high) items.push(`${c} is ${inr(v)} this month, above your usual ${inr(Math.round(before[c] || 0))}. Watch this one.`);
  }
  const lent = live().filter((e) => e.status === "lent"); if (lent.length) items.push(`Lent or borrowed and still open: ${lent.map((e) => `${title(e)} ${inr(e.amount_paise)}`).join(", ")}.`);
  return card("What to do now", el("p", { class: "muted" }, "Worked out on your phone from your own records."), items.length ? el("ul", {}, items.map((x) => el("li", {}, x))) : "Nothing needs attention.");
}
