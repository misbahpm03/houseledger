import { SUPABASE_URL, SUPABASE_ANON_KEY, HOUSE_NAME, CURRENCY, APP_SCHEME, PUBLIC_BACKEND_READY, LEGACY_MESS_ID } from './config.js';
import { settle } from './calc.js';
import * as store from './store.js';
import { localClient } from './local.js';
import { remoteClient } from './remote.js';
import qrcode from './vendor/qrcode.mjs';

// No real keys yet → the existing house runs on local demo data (mock.js).
const DEMO = SUPABASE_URL.includes('YOUR-PROJECT');
const liveSb = DEMO
  ? (await import('./mock.js')).mockClient()
  : window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = s => document.querySelector(s);
const localDate = d => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const money = n => `${n < 0 ? '−' : ''}${CURRENCY}${Math.round(Math.abs(n)).toLocaleString()}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const sum = (rows, f) => rows.reduce((s, r) => s + Number(f(r)), 0);
const dayLabel = (d, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(d + 'T00:00').toLocaleDateString(undefined, opts);
const monthLabel = m => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
};
const CATS = {
  food: { label: 'Bazar', hint: 'Groceries for the meal' },
  rent: { label: 'Rent', hint: 'Split by rent share' },
  utility: { label: 'Bills', hint: 'Electricity, gas, internet' },
  other: { label: 'Other', hint: 'Cook, cleaning, repairs' },
};
const TABS = { overview: 'Overview', meals: 'Meals', money: 'Money', spending: 'Spending', members: 'Members' };
const LIVE_KEY = 'house-ledger-live-v1';
const MOBILE_KEY = 'house-ledger-mobiles-v1';

const today = localDate(new Date());
const state = {
  screen: 'welcome',
  tab: location.hash.slice(1) || 'overview',
  day: today,
  month: today.slice(0, 7),
  manager: false,
  email: null,
  login: false,
  money: 'expenses',
  draft: {},
  sheet: null,
  memberId: null,
  memberName: null,
  pick: null,
  joinPrefill: null,
  flowError: '',
  dialog: null,
  settingsBack: 'overview',
};

let mode = 'boot'; // boot | live | local
let ctx = null;    // local mess context
let sb = liveSb;   // active data client
let members = [], meals = [], expenses = [], deposits = [];

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = `show ${kind}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 3500);
}

function setBusy(on, label) {
  document.querySelectorAll('button, input, select').forEach(el => { if (el.closest('form') || el.dataset.action || el.dataset.nav) el.disabled = !!on; });
  const t = $('#loading');
  if (t) { t.className = on ? 'show' : ''; t.textContent = label || 'Please wait…'; }
  document.body.classList.toggle('busy', !!on);
}

async function q(promise) {
  const { data, error } = await promise;
  if (error) { toast(error.message, 'error'); throw error; }
  return data;
}

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  return [`${month}-01`, localDate(new Date(y, m, 1))]; // [first day, first day of next month)
}

async function load() {
  const [from, to] = monthRange(state.month);
  const inMonth = t => sb.from(t).select('*').gte('date', from).lt('date', to).order('date', { ascending: false });
  [members, meals, expenses, deposits] = await Promise.all([
    q(sb.from('members').select('*').order('name')),
    q(inMonth('meals')), q(inMonth('expenses')), q(inMonth('deposits')),
  ]);
  if (mode === 'local') {
    const c = store.current();
    if (!c) { showWelcome(); return; }
    ctx = c;
    state.manager = c.role !== 'member';
    state.memberId = c.memberId;
    state.memberName = c.memberName;
  }
  render();
}

const savedMeals = id => Number(meals.find(x => x.member_id === id && x.date === state.day)?.count ?? 0);
const dirty = () => Object.keys(state.draft).length > 0;
const leaveDay = () => !dirty() || confirm('You have meals that aren\'t submitted. Discard them?');
const nameOf = id => members.find(m => m.id === id)?.name ?? 'House fund';
const mobiles = () => {
  let map = {};
  try { map = JSON.parse(localStorage.getItem(MOBILE_KEY)) || {}; } catch {}
  members.forEach(m => { if (m.mobile) map[m.id] = m.mobile; });
  return map;
};
const saveMobiles = m => { try { localStorage.setItem(MOBILE_KEY, JSON.stringify(m)); } catch {} };
const options = (selected, withFund) =>
  (withFund ? `<option value="">House fund</option>` : '') +
  members.filter(m => m.active).map(m =>
    `<option value="${m.id}" ${m.id === selected ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
const initials = name => esc(String(name || '?').trim().slice(0, 1).toUpperCase() || '?');

const liveLinked = () => { try { return !!JSON.parse(localStorage.getItem(LIVE_KEY))?.linked; } catch { return false; } };
const setLiveLinked = v => { try { localStorage.setItem(LIVE_KEY, JSON.stringify({ linked: !!v })); } catch {} };

// Slow or offline Supabase checks must never hold up the app shell.
const withTimeout = (promise, ms) => Promise.race([
  Promise.resolve(promise).catch(() => null),
  new Promise(resolve => setTimeout(() => resolve(null), ms)),
]);

// ---------- public flow: helpers ----------

const backIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>`;
const gearIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 7a2 2 0 1 0 0 .01M8 17a2 2 0 1 0 0 .01"/></svg>`;
const mailIcon = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3.5 7l7.3 5.2a2 2 0 0 0 2.4 0L20.5 7"/></svg>`;
const checkIcon = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>`;

const flowHead = (title, back, step = '') => `<div class="flow-head">
  ${back ? `<button class="back-btn" data-nav="${back}" aria-label="Back">${backIcon}</button>` : '<span class="back-gap" aria-hidden="true"></span>'}
  <h2>${title}</h2>
  ${step ? `<span class="step">${step}</span>` : ''}
</div>`;

const flowError = () => state.flowError ? `<p class="formerr" role="alert">${esc(state.flowError)}</p>` : '';

function passwordProblems(pw, email) {
  const out = [];
  if (!pw || pw.length < 8) out.push('Use at least 8 characters.');
  if (!/[\d\W_]/.test(pw)) out.push('Add a number or symbol.');
  const e = String(email || '').toLowerCase();
  if (pw && (pw.toLowerCase() === e || pw.toLowerCase() === e.split('@')[0])) out.push('Don\'t use your email as the password.');
  return out;
}

const checklistHtml = `<div class="checklist" data-checks>
  <div data-check="len"><span class="no">○</span> At least 8 characters</div>
  <div data-check="char"><span class="no">○</span> One number or symbol</div>
  <div data-check="email"><span class="no">○</span> Not your email</div>
</div>`;

function updateChecks(form) {
  const pw = form.querySelector('[name="password"]')?.value ?? '';
  const email = String(form.dataset.email || '').toLowerCase();
  const res = {
    len: pw.length >= 8,
    char: /[\d\W_]/.test(pw),
    email: !!pw && pw.toLowerCase() !== email && pw.toLowerCase() !== email.split('@')[0],
  };
  form.querySelectorAll('[data-check]').forEach(el => {
    const ok = res[el.dataset.check];
    const span = el.querySelector('span');
    if (span) { span.className = ok ? 'ok' : 'no'; span.textContent = ok ? '✓' : '○'; }
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toast('Copied');
    } catch { toast('Could not copy', 'error'); }
  }
}

async function shareText(text, title = 'House Ledger') {
  const P = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins;
  if (P?.Share) {
    try { await P.Share.share({ title, text, dialogTitle: title }); return; } catch { /* fall through */ }
  }
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; } catch { /* fall through */ }
  }
  await copyText(text);
}

async function sendInviteEmail({ email, inviteLink, messName, role, invitedBy }) {
  if (DEMO || !PUBLIC_BACKEND_READY) return { ok: false, skipped: true };
  try {
    const { data, error } = await liveSb.functions.invoke('send-invite', {
      body: { email, inviteLink, messName, role, invitedBy },
    });
    if (error) return { ok: false, error: error.message || String(error) };
    return data || { ok: false };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

const joinLink = mess => `${APP_SCHEME}://join?code=${mess.code}&key=${mess.joinPassword}`;

function paintQR() {
  document.querySelectorAll('[data-qr]').forEach(el => {
    try {
      const qr = qrcode(0, 'M');
      qr.addData(el.dataset.qr);
      qr.make();
      el.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true });
    } catch { el.innerHTML = ''; }
  });
}

// ---------- boot / mode ----------

function adoptLocal(c) {
  mode = 'local';
  ctx = c;
  sb = c?.mess?.remote ? remoteClient(liveSb, c.mess.id) : localClient();
  state.manager = c.role !== 'member';
  state.email = c.email ?? null;
  state.memberId = c.memberId;
  state.memberName = c.memberName;
  state.month = today.slice(0, 7);
  state.day = today;
  state.draft = {};
  state.money = 'expenses';
  state.sheet = null;
  state.dialog = null;
  state.pick = null;
  state.flowError = '';
  state.login = false;
}

async function startLocal(c) {
  adoptLocal(c);
  if (c?.mess?.remote) sb = remoteClient(liveSb, c.mess.id);
  state.screen = 'ledger';
  state.tab = 'overview';
  await load();
}

async function startLive(messId = LEGACY_MESS_ID) {
  mode = 'live';
  sb = remoteClient(liveSb, messId);
  ctx = null;
  state.manager = false;
  state.email = null;
  state.memberId = null;
  state.memberName = null;
  state.screen = 'ledger';
  state.tab = 'overview';
  state.login = false;
  state.dialog = null;
  state.sheet = null;
  state.month = today.slice(0, 7);
  state.day = today;
  state.draft = {};
  render();
  await load();
  try {
    const res = await withTimeout(liveSb.auth.getSession?.(), 2500);
    const data = res?.data;
    await onSession(data?.session ?? null);
  } catch { /* the auth listener will catch up */ }
}

function showWelcome() {
  mode = 'boot';
  ctx = null;
  state.manager = false;
  state.email = null;
  state.memberId = null;
  state.memberName = null;
  state.screen = 'welcome';
  state.pick = null;
  state.joinPrefill = null;
  state.flowError = '';
  state.dialog = null;
  state.sheet = null;
  state.login = false;
  render();
}

function refreshCtx() {
  if (mode !== 'local') return;
  const c = store.current();
  if (!c) { showWelcome(); return false; }
  ctx = c;
  state.manager = c.role !== 'member';
  state.email = c.email ?? null;
  state.memberId = c.memberId;
  state.memberName = c.memberName;
  return true;
}

async function doSignOut() {
  if (mode === 'live') {
    mode = 'boot';
    setLiveLinked(false);
    try { await liveSb.auth.signOut(); } catch {}
  } else {
    const wasRemote = !!ctx?.mess?.remote;
    store.signOutLocal();
    if (wasRemote) { try { await liveSb.auth.signOut(); } catch {} }
  }
  showWelcome();
}

function nav(name) {
  if (name === 'welcome') { store.clearPending(); showWelcome(); return; }
  if (name === 'create') {
    store.clearPending();
    state.screen = 'create'; state.flowError = '';
  } else if (name === 'join') {
    store.clearPending();
    state.screen = 'join'; state.flowError = ''; state.joinPrefill = null;
  } else if (name === 'check') {
    if (!store.pendingCreate()) { showWelcome(); return; }
    state.screen = 'check'; state.flowError = '';
  } else if (name === 'password') {
    if (!store.pendingCreate()) { showWelcome(); return; }
    state.screen = 'password'; state.flowError = '';
  } else if (name === 'back-ledger') {
    state.screen = 'ledger';
    state.tab = state.settingsBack || 'overview';
    state.dialog = null;
    render();
    scrollTo(0, 0);
    return;
  } else if (name === 'ledger') {
    state.screen = 'ledger'; state.tab = 'overview'; state.dialog = null;
    load();
    scrollTo(0, 0);
    return;
  } else {
    state.screen = name; state.flowError = '';
  }
  render();
  scrollTo(0, 0);
}

// ---------- flow views ----------

const flowViews = {
  welcome() {
    return `<div class="flow-shell welcome">
      <div class="brandline"><span class="mark">৳</span> House Ledger</div>
      <div class="hero-copy">
        <h1>One mess.<br>One ledger.</h1>
        <p>Meals, bazar, rent and bills — shared without the group-chat maths.</p>
      </div>
      <div class="hero welcome-rate">
        <p class="hero-label">Meal rate · ${monthLabel(state.month)}</p>
        <p class="rate">${CURRENCY}41<span>.08</span></p>
        <div class="hero-stats">
          <div><b>240</b><span>meals</span></div>
          <div><b>${CURRENCY}9,860</b><span>bazar</span></div>
          <div><b>Bazar only</b><span>no bills</span></div>
        </div>
      </div>
      <div class="stack welcome-actions">
        <button class="btn" data-nav="create">Create a mess</button>
        <button class="btn ghost" data-nav="join">Join a mess</button>
        <button class="linkbtn" data-nav="signin">I'm a manager — sign in</button>
      </div>
      <div class="grow"></div>
      <p class="foot">Free to use · Works offline</p>
      <button class="linkbtn tiny" data-action="open-live">${DEMO ? 'Open the demo house' : 'Open the existing house'}</button>
    </div>`;
  },

  create() {
    return `<div class="flow-shell">
      ${flowHead('Create a mess', 'welcome', '1 of 2')}
      <h3 class="big">Start your mess</h3>
      <p class="lede">You'll be the manager. You can add more managers later.</p>
      <form class="stack" data-form="create">
        <label class="field"><span>House name</span><input name="house" maxlength="60" placeholder="Our House" autocomplete="organization" required></label>
        <label class="field"><span>Your name</span><input name="name" maxlength="40" placeholder="Misabah" autocomplete="name" required></label>
        <label class="field"><span>Email</span><input name="email" type="email" placeholder="you@example.com" autocomplete="email" inputmode="email" required></label>
        ${flowError()}
        <div class="info"><span class="ic">✉</span><span>We'll email you an <b>invite link</b>. Open it to set your password and create the mess.</span></div>
        <button class="btn">Create mess</button>
      </form>
      <button class="linkbtn" data-nav="join">Already have a mess? Join instead</button>
      <p class="foot">The email is your manager sign-in.</p>
    </div>`;
  },

  check() {
    const p = store.pendingCreate();
    if (!p) return flowViews.welcome();
    return `<div class="flow-shell">
      ${flowHead('Check your email', 'create')}
      <div class="mail">${mailIcon}</div>
      <div class="center">
        <h3 class="big">Check your inbox</h3>
        <p class="lede">We sent an <b>invite link</b> to <b>${esc(p.email)}</b>. Open it on this phone to set your password and finish setting up <b>${esc(p.houseName)}</b>.</p>
      </div>
      <div class="info"><span class="ic">i</span><span>The link opens <b>House Ledger</b> directly. If it doesn't, it shows a <b>Continue in app</b> button.</span></div>
      <div class="stack" style="margin-top:14px">
        <button class="btn" data-action="open-mail">Open email app</button>
        <button class="btn ghost" data-action="resend">Resend invite</button>
        <button class="linkbtn" data-action="change-email">Use a different email</button>
      </div>
      <p class="foot">Single use · expires in 24 hours</p>
    </div>`;
  },

  password() {
    const p = store.pendingCreate();
    if (!p) return flowViews.welcome();
    return `<div class="flow-shell">
      ${flowHead('Set your password', 'check', 'Invite link')}
      <h3 class="big">You're almost in</h3>
      <p class="lede">You opened the invite link for <b>${esc(p.houseName)}</b>. Set a password to create your manager account.</p>
      <form class="stack" data-form="set-password" data-email="${esc(p.email)}">
        <label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" placeholder="At least 8 characters" required></label>
        <label class="field"><span>Confirm password</span><input name="confirm" type="password" autocomplete="new-password" placeholder="Repeat it" required></label>
        ${checklistHtml}
        ${flowError()}
        <button class="btn">Create account</button>
        <button type="button" class="linkbtn" data-nav="check">Back to email</button>
      </form>
      <p class="foot">This email becomes your sign-in. You can change the password later.</p>
    </div>`;
  },

  ready() {
    const c = ctx || store.current();
    if (!c) return flowViews.welcome();
    const m = c.mess;
    const link = joinLink(m);
    return `<div class="flow-shell">
      ${flowHead('Mess ready')}
      <div class="okmark">${checkIcon}</div>
      <div class="center">
        <h3 class="big">Your mess is ready</h3>
        <p class="lede">Share these two codes with the people in your mess.</p>
      </div>
      <div class="stack">
        <div class="code-card"><div><small>Mess ID</small><b>${esc(m.code)}</b></div><button class="copy" data-copy="${esc(m.code)}">Copy</button></div>
        <div class="code-card"><div><small>Join password</small><b>${esc(m.joinPassword)}</b></div><button class="copy" data-copy="${esc(m.joinPassword)}">Copy</button></div>
        <div class="qr-row">
          <div class="qr" data-qr="${esc(link)}"></div>
          <div><b>Scan to join</b><span>Members can scan this instead of typing both codes.</span></div>
        </div>
      </div>
      <div class="stack" style="margin-top:14px">
        <button class="btn" data-nav="add">Add members now</button>
        <button class="btn ghost" data-action="share-invite">Share codes</button>
        <button class="linkbtn" data-nav="ledger">I'll do this later</button>
      </div>
      <p class="foot">Members can view the mess. Only managers can edit it.</p>
    </div>`;
  },

  add() {
    const c = ctx || store.current();
    if (!c) return flowViews.welcome();
    const list = c.mess.ledger.members;
    const rows = list.map(m => `<div class="pick-row">
      <span class="av ${m.active ? '' : 'g'}">${initials(m.name)}</span>
      <span class="who"><b>${esc(m.name)}</b><small>${m.id === c.memberId ? 'You · Manager' : (m.mobile ? esc(m.mobile) : (m.active ? 'Lives here' : 'Meals only'))}</small></span>
      ${m.id === c.memberId ? '' : `<button class="x" data-action="remove-member" data-id="${m.id}" aria-label="Remove ${esc(m.name)}">×</button>`}
    </div>`).join('');
    return `<div class="flow-shell">
      ${flowHead('Add members', 'ready', 'Optional')}
      <h3 class="big">Who lives here?</h3>
      <p class="lede">Add the people in your mess. You can do this any time from Members.</p>
      <div class="stack">${rows || '<p class="empty">No members yet.</p>'}</div>
      <form data-form="quick-member" style="margin-top:10px">
        <div class="addrow">
          <input class="name" name="name" placeholder="Name" maxlength="40" required autocomplete="off">
          <input class="mob" name="mobile" type="tel" inputmode="tel" placeholder="01XXX-XXXXXX" autocomplete="off">
          <button class="sq" aria-label="Add member">+</button>
        </div>
        <label class="checkline" style="margin-top:8px"><input type="checkbox" name="guest"> Meals only (guest)</label>
        ${flowError()}
      </form>
      <div class="stack" style="margin-top:16px">
        <button class="btn" data-nav="ledger">Done</button>
        <button class="linkbtn" data-nav="ledger">Skip for now</button>
      </div>
      <p class="foot">Guests are added with “Meals only” on.</p>
    </div>`;
  },

  join() {
    const pre = state.joinPrefill || {};
    return `<div class="flow-shell">
      ${flowHead('Join a mess', 'welcome')}
      <h3 class="big">Join a mess</h3>
      <p class="lede">Enter the codes your manager shared with you.</p>
      <form class="stack" data-form="join">
        <label class="field"><span>Mess ID</span><input name="code" class="mono-input" value="${esc(pre.code || '')}" placeholder="M7K4Q2" maxlength="12" autocomplete="off" autocapitalize="characters" required></label>
        <label class="field"><span>Join password</span>
          <div class="input-with-action">
            <input name="key" class="mono-input" type="password" value="${esc(pre.key || '')}" placeholder="TIGER7" maxlength="24" autocomplete="off" autocapitalize="characters" required>
            <button type="button" class="eye" data-action="toggle-key">show</button>
          </div>
        </label>
        ${flowError()}
        <div class="info"><span class="ic">i</span><span>Both codes are <b>case-insensitive</b>. Ask your manager if they don't work.</span></div>
        <button class="btn">Join mess</button>
      </form>
      <button class="linkbtn" data-action="create-instead">Create a new mess instead</button>
      <p class="foot">Joining is free. No email needed for members.</p>
    </div>`;
  },

  pick() {
    const pj = store.pendingJoin();
    if (!pj) {
      return `<div class="flow-shell">
        ${flowHead('Join a mess', 'welcome')}
        <h3 class="big">Join again</h3>
        <p class="lede">This join has expired. Enter the codes once more.</p>
        <button class="btn" data-nav="join">Enter codes</button>
      </div>`;
    }
    const { mess } = pj;
    const roster = mess.members || mess.ledger?.members || [];
    let pick = state.pick;
    if (pick && !roster.some(m => m.id === pick)) pick = null;
    const rows = roster.map(m => `<button class="pick-row ${pick === m.id ? 'on' : ''}" data-pick="${m.id}" aria-pressed="${pick === m.id}">
      <span class="av ${m.active ? '' : 'g'}">${initials(m.name)}</span>
      <span class="who"><b>${esc(m.name)}</b><small>${m.mobile ? esc(m.mobile) : (m.active ? 'Lives here' : 'Guest')}</small></span>
      <span class="radio" aria-hidden="true"></span>
    </button>`).join('');
    return `<div class="flow-shell">
      ${flowHead("You're in", 'pick-back', esc(mess.houseName))}
      <h3 class="big">Who are you?</h3>
      <p class="lede">Pick your name from the list your manager added. This only personalises your view.</p>
      ${rows ? `<div class="stack">${rows}</div>
        <div class="info" style="margin-top:12px"><span class="ic">i</span><span>Not on the list? Ask your manager to add your name in <b>Members</b>, then join again.</span></div>
        <div class="stack" style="margin-top:14px">
          <button class="btn" data-action="pick-continue" ${pick ? '' : 'disabled'}>Continue to mess</button>
        </div>` : `<div class="info"><span class="ic">i</span><span>Your manager hasn't added anyone yet. Ask them to add your name in <b>Members</b>, then join again.</span></div>
        <button class="btn ghost" style="margin-top:14px" data-nav="welcome">Back to start</button>`}
      <p class="foot">Joining is read-only. Managers still update the ledger.</p>
    </div>`;
  },

  signin() {
    return `<div class="flow-shell">
      ${flowHead('Manager sign in', 'welcome')}
      <h3 class="big">Welcome back</h3>
      <p class="lede">Sign in with the email that manages your mess.</p>
      <form class="stack" data-form="local-signin">
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" inputmode="email" required></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
        ${flowError()}
        <button class="btn">Sign in</button>
      </form>
      <button class="linkbtn" data-action="forgot-password">Forgot password?</button>
      ${DEMO ? '' : `<button class="linkbtn" data-nav="live-login">Sign in to the existing house</button>`}
      <p class="foot">Only managers sign in. Members join with codes.</p>
    </div>`;
  },

  'live-login'() {
    return `<div class="flow-shell">
      ${flowHead('Existing house', 'signin')}
      <h3 class="big">Manager sign in</h3>
      <p class="lede">This opens the house that was already set up on Supabase.</p>
      <form class="stack" data-form="live-login">
        <label class="field"><span>Email</span><input name="email" type="email" value="${DEMO ? 'manager@demo' : ''}" autocomplete="username" required></label>
        <label class="field"><span>Password</span><input name="password" type="password" value="${DEMO ? 'demo' : ''}" autocomplete="current-password" required></label>
        ${flowError()}
        <button class="btn">Sign in</button>
      </form>
      <p class="foot">The public create/join flow is local until the new backend lands.</p>
    </div>`;
  },

  invite() {
    const pm = store.pendingManagerInvite();
    if (!pm) {
      return `<div class="flow-shell">
        ${flowHead('Manager invite')}
        <h3 class="big">This invite is no longer valid</h3>
        <p class="lede">It may have expired or already been used. Ask a manager to send a new one.</p>
        <button class="btn" data-nav="welcome">Back to start</button>
      </div>`;
    }
    const { mess, invite } = pm;
    if (invite.expiresAt && Date.now() > invite.expiresAt) {
      return `<div class="flow-shell">
        ${flowHead('Manager invite')}
        <h3 class="big">This invite has expired</h3>
        <p class="lede">Ask a manager to send you a new link.</p>
        <button class="btn" data-nav="welcome">Back to start</button>
      </div>`;
    }
    return `<div class="flow-shell">
      ${flowHead('Join as manager', '', esc(mess.houseName))}
      <h3 class="big">You've been invited</h3>
      <p class="lede"><b>${esc(invite.invitedBy || 'A manager')}</b> invited you to manage <b>${esc(mess.houseName)}</b>. Set a password to accept.</p>
      <form class="stack" data-form="accept-invite" data-email="${esc(invite.email)}">
        <label class="field"><span>Your name</span><input name="name" maxlength="40" placeholder="Nayeem" autocomplete="name" required></label>
        <label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" placeholder="At least 8 characters" required></label>
        <label class="field"><span>Confirm password</span><input name="confirm" type="password" autocomplete="new-password" placeholder="Repeat it" required></label>
        ${checklistHtml}
        ${flowError()}
        <button class="btn">Accept invite</button>
        <button type="button" class="linkbtn" data-action="decline-invite">Decline</button>
      </form>
      <p class="foot">You'll be able to edit meals, money, members and the mess codes.</p>
    </div>`;
  },

  settings() {
    if (!ctx) return flowViews.welcome();
    const c = ctx;
    const m = c.mess;
    const manager = c.role !== 'member';

    if (!manager) {
      return `<div class="flow-shell">
        ${flowHead('Your mess', 'back-ledger')}
        <div class="sect">
          <span class="slabel">Mess</span>
          <div class="srow"><span>House</span><b>${esc(m.houseName)}</b></div>
          <div class="srow"><span>Mess ID</span><b class="mono">${esc(m.code)}</b><button class="edit" data-copy="${esc(m.code)}">Copy</button></div>
          <div class="srow"><span>You</span><b>${esc(c.memberName)}</b></div>
        </div>
        <div class="sect">
          <span class="slabel">Account</span>
          <div class="srow"><span>Access</span><b>Read only</b></div>
        </div>
        <div class="stack">
          <button class="btn danger" data-action="leave-mess">Leave this mess</button>
          <button class="btn ghost" data-action="signout">Sign out</button>
        </div>
        <p class="foot">Meals and bills are updated by your manager.</p>
      </div>`;
    }

    const isOwner = c.role === 'owner';
    const active = (m.managers ?? []).filter(x => x.status === 'active');
    const pending = (m.managers ?? []).filter(x => x.status === 'pending');
    const mgrRows = active.map(x => `<div class="mgr">
      <span class="av">${initials(x.name || x.email)}</span>
      <span class="who"><b>${esc(x.email)}</b><small>${esc(x.name || 'Manager')} · ${x.role === 'owner' ? 'Owner' : 'Manager'}${x.email === c.email ? ' · You' : ''}</small></span>
    </div>`).join('') + pending.map(x => `<div class="mgr">
      <span class="av g">@</span>
      <span class="who"><b>${esc(x.email)}</b><small class="pending">Invited · expires in 24h</small></span>
      <button class="mini" data-action="open-manager-invite" data-token="${esc(x.token)}">Open</button>
      <button class="mini danger" data-action="revoke-invite" data-token="${esc(x.token)}">Revoke</button>
    </div>`).join('');

    return `<div class="flow-shell">
      ${flowHead('Mess settings', 'back-ledger')}
      <div class="sect">
        <span class="slabel">Mess</span>
        <div class="srow"><span>House name</span><b>${esc(m.houseName)}</b><button class="edit" data-dialog="house">Edit</button></div>
        <div class="srow"><span>Mess ID</span><b class="mono">${esc(m.code)}</b><button class="edit" data-copy="${esc(m.code)}">Copy</button></div>
        <div class="srow"><span>Join password</span><b class="mono">${esc(m.joinPassword)}</b><button class="edit" data-action="new-password">New</button></div>
        <div class="srow"><span>Share invite</span><button class="edit" data-action="share-invite">Share</button></div>
      </div>
      <div class="sect">
        <span class="slabel">Managers</span>
        ${mgrRows}
        <button class="dashed" data-dialog="manager"><b>+</b> Add manager by email</button>
        <p class="note" style="margin-top:7px">Any manager can invite another. Managers can edit everything you can.</p>
      </div>
      <div class="sect">
        <span class="slabel">Account</span>
        <div class="srow linkrow" data-dialog="password"><span>Change password</span><span>›</span></div>
        <div class="srow linkrow" data-action="notifications"><span>Notifications</span><span>›</span></div>
      </div>
      <div class="stack">
        <button class="btn danger" data-action="leave-mess">Leave this mess</button>
        ${isOwner ? `<button class="btn ghost" data-action="delete-mess">Delete this mess</button>` : ''}
        <button class="btn ghost" data-action="signout">Sign out</button>
      </div>
      <p class="foot">Only the owner can delete a mess.</p>
      ${dialogMarkup()}
    </div>`;
  },
};

function dialogMarkup() {
  const dlg = state.dialog;
  if (!dlg || !ctx) return '';
  let body = '';
  if (dlg.kind === 'manager') {
    body = `<h2>Add a manager</h2>
      <p class="lede">They'll get an <b>invite link</b> to manage <b>${esc(ctx.mess.houseName)}</b>.</p>
      <form class="stack" data-form="add-manager">
        <label class="field"><span>Email</span><input name="email" type="email" value="${esc(dlg.email || '')}" placeholder="friend@example.com" autocomplete="email" required></label>
        ${dlg.error ? `<p class="formerr" role="alert">${esc(dlg.error)}</p>` : ''}
        <button class="btn">Send invite</button>
        <button type="button" class="linkbtn" data-close-dialog>Cancel</button>
      </form>`;
  } else if (dlg.kind === 'invite-result') {
    const link = store.createInviteLink(dlg.token);
    body = `<h2>Invite ready</h2>
      <p class="lede">Send this link to <b>${esc(dlg.email)}</b>. It expires in 24 hours.</p>
      <div class="code-card"><div style="min-width:0"><small>Invite link</small><b class="linktext">${esc(link)}</b></div></div>
      <div class="stack" style="margin-top:12px">
        <button class="btn" data-copy="${esc(link)}">Copy invite link</button>
        <button class="btn ghost" data-action="open-invite" data-token="${esc(dlg.token)}">Open invite (demo)</button>
        <button class="linkbtn" data-close-dialog>Done</button>
      </div>
      <p class="note" style="margin-top:10px">Email delivery arrives with the backend. On this device you can open the invite to see the accept screen.</p>`;
  } else if (dlg.kind === 'password') {
    body = `<h2>Change password</h2>
      <p class="lede">Use at least 8 characters, including a number or symbol.</p>
      <form class="stack" data-form="change-password" data-email="${esc(state.email || '')}">
        <label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" required></label>
        <label class="field"><span>Confirm password</span><input name="confirm" type="password" autocomplete="new-password" required></label>
        ${dlg.error ? `<p class="formerr" role="alert">${esc(dlg.error)}</p>` : ''}
        <button class="btn">Save password</button>
        <button type="button" class="linkbtn" data-close-dialog>Cancel</button>
      </form>`;
  } else if (dlg.kind === 'house') {
    body = `<h2>House name</h2>
      <form class="stack" data-form="rename-house">
        <label class="field"><span>Name</span><input name="house" value="${esc(ctx.mess.houseName)}" maxlength="60" required></label>
        ${dlg.error ? `<p class="formerr" role="alert">${esc(dlg.error)}</p>` : ''}
        <button class="btn">Save name</button>
        <button type="button" class="linkbtn" data-close-dialog>Cancel</button>
      </form>`;
  }
  return `<div class="sheet-wrap" id="dialog-wrap"><div class="dialog" role="dialog" aria-modal="true">
    <span class="grab" aria-hidden="true"></span>${body}
  </div></div>`;
}

// ---------- ledger views ----------

function balanceRows(s, opts = {}) {
  const rows = s.rows.filter(r => r.cost || r.paid);
  const maxBal = Math.max(1, ...rows.map(r => Math.abs(r.balance)));
  return rows.sort((a, b) => a.balance - b.balance).map(r => {
    const w = (Math.abs(r.balance) / maxBal) * 50;
    const side = r.balance >= 0 ? 'gets' : 'owes';
    const you = opts.me && r.id === opts.me ? ' <span class="you">You</span>' : '';
    return `<details class="person">
      <summary>
        <span class="avatar">${initials(r.name)}</span>
        <span class="pname">${esc(r.name)}${you}<small>${r.meals} meals</small></span>
        <span class="dbar" aria-hidden="true"><i class="${side}" style="width:${w}%"></i></span>
        <span class="bal ${side}">${r.balance >= 0 ? 'Gets' : 'Owes'}<b>${money(Math.abs(r.balance))}</b></span>
      </summary>
      <dl class="break">
        <div><dt>Meals</dt><dd>${r.meals} × ${money(s.mealRate)} <b>${money(r.foodCost)}</b></dd></div>
        <div><dt>Rent share (if included)</dt><dd><b>${money(r.rent)}</b></dd></div>
        <div><dt>Bills & other (if included)</dt><dd><b>${money(r.shared)}</b></dd></div>
        <div class="total"><dt>This month's cost</dt><dd><b>${money(r.cost)}</b></dd></div>
        <div><dt>Paid in (deposits & purchases)</dt><dd><b>${money(r.paid)}</b></dd></div>
      </dl>
    </details>`;
  }).join('');
}

function memberOverview() {
  const s = settle(members, meals, expenses, deposits);
  const mine = s.rows.find(r => r.id === state.memberId);
  const spent = sum(expenses, e => e.amount);
  const byCat = Object.keys(CATS).map(k => [k, sum(expenses.filter(e => e.category === k), e => e.amount)]);
  const [rateInt, rateFrac] = s.mealRate.toFixed(2).split('.');
  if (!mine) return '<p class="empty">Your member record is missing. Ask your manager to add you again.</p>';
  const positive = mine.balance >= 0;
  return `
    <section class="hero rate-mini">
      <p class="hero-label">Cost of one meal · ${monthLabel(state.month)} (bazar only)</p>
      <p class="rate">${CURRENCY}${Number(rateInt).toLocaleString()}<span>.${rateFrac}</span></p>
      <div class="hero-stats">
        <div><b>${s.totalMeals}</b><span>meals eaten</span></div>
        <div><b>${money(s.food)}</b><span>spent on bazar</span></div>
        <div><b>${money(s.fund)}</b><span>cash in fund</span></div>
      </div>
    </section>

    <section class="yours">
      <div class="yours-head"><span>Your ${monthLabel(state.month)}</span>
        <span class="pill ${positive ? 'green' : 'red'}">${positive ? 'Gets' : 'Owes'} ${money(Math.abs(mine.balance))}</span></div>
      <div class="yline"><span>Meals · ${mine.meals}</span><b>${money(mine.foodCost)}</b></div>
      <div class="yline"><span>Rent share</span><b>${money(mine.rent)}</b></div>
      <div class="yline"><span>Bills share</span><b>${money(mine.shared)}</b></div>
      <div class="yline"><span>Paid in</span><b>${money(mine.paid)}</b></div>
      <p class="note">View only — your manager updates the ledger.</p>
    </section>

    <section>
      <h2 class="whohead"><span>Who owes what</span><small>This month</small></h2>
      ${balanceRows(s, { me: state.memberId }) || '<p class="empty">Nothing recorded this month yet.</p>'}
      <div class="info" style="margin-top:12px"><span class="ic">i</span><span>Meals and bills are updated by your manager. <b>Ask for a correction</b> if something looks off.</span></div>
    </section>

    ${spent ? `<section>
      <h2>Where ${money(spent)} went</h2>
      <div class="stack" role="img" aria-label="Spending by category">
        ${byCat.filter(([, v]) => v).map(([k, v]) => `<i class="c-${k}" style="flex:${v}"></i>`).join('')}
      </div>
      <ul class="legend">
        ${byCat.map(([k, v]) => `<li><i class="c-${k}"></i><span>${CATS[k].label}<small>${CATS[k].hint}</small></span><b>${money(v)}</b></li>`).join('')}
      </ul>
    </section>` : ''}`;
}

const views = {
  overview() {
    if (mode === 'local' && !state.manager && state.memberId) return memberOverview();
    const s = settle(members, meals, expenses, deposits);
    const spent = sum(expenses, e => e.amount);
    const byCat = Object.keys(CATS).map(k => [k, sum(expenses.filter(e => e.category === k), e => e.amount)]);
    const people = balanceRows(s);
    const [rateInt, rateFrac] = s.mealRate.toFixed(2).split('.');
    const emptyMonth = !meals.length && !expenses.length && !deposits.length;

    return `
      <section class="hero">
        <p class="hero-label">Cost of one meal this month (bazar only)</p>
        <p class="rate">${CURRENCY}${Number(rateInt).toLocaleString()}<span>.${rateFrac}</span></p>
        <div class="hero-stats">
          <div><b>${s.totalMeals}</b><span>meals eaten</span></div>
          <div><b>${money(s.food)}</b><span>spent on bazar</span></div>
          <div><b>${money(s.fund)}</b><span>cash in fund</span></div>
        </div>
      </section>

      <section>
        <h2>Who owes what</h2>
        ${people || '<p class="empty">Nothing recorded this month yet.</p>'}
        ${people ? '<p class="hint">Tap a name to see how it adds up. Guests pay for meals only.</p>' : ''}

      </section>

      ${spent ? `<section>
        <h2>Where ${money(spent)} went</h2>
        <div class="stack" role="img" aria-label="Spending by category">
          ${byCat.filter(([, v]) => v).map(([k, v]) => `<i class="c-${k}" style="flex:${v}"></i>`).join('')}
        </div>
        <ul class="legend">
          ${byCat.map(([k, v]) => `<li><i class="c-${k}"></i><span>${CATS[k].label}<small>${CATS[k].hint}</small></span><b>${money(v)}</b></li>`).join('')}
        </ul>
      </section>` : ''}
      ${state.manager ? `<section>
        <button class="primary wide" id="report">Download monthly report (PDF)</button>
        <p class="hint">Everything for this month: who owes what, the meal sheet, every expense and deposit.</p>
      </section>` : ''}`;
  },

  meals() {
    const [y, m] = state.month.split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday first
    const perDay = {};
    meals.forEach(x => (perDay[x.date] = (perDay[x.date] || 0) + Number(x.count)));
    const max = Math.max(1, ...Object.values(perDay));
    const cells = Array.from({ length: offset }, () => '<span></span>').concat(
      Array.from({ length: days }, (_, i) => {
        const d = `${state.month}-${String(i + 1).padStart(2, '0')}`;
        const n = perDay[d] || 0;
        return `<button class="cell ${d === state.day ? 'sel' : ''} ${d === today ? 'today' : ''} ${d > today ? 'future' : ''}"
          data-day="${d}" style="--i:${n / max}" aria-label="${dayLabel(d)}, ${n} meals" aria-pressed="${d === state.day}">
          <span>${i + 1}</span><small>${n || ''}</small></button>`;
      })).join('');

    const dayMeals = members.map(mm => {
      const saved = savedMeals(mm.id);
      const n = state.draft[mm.id] ?? saved;
      return `<li class="meal ${n !== saved ? 'changed' : ''}">
        <span class="avatar">${initials(mm.name)}</span>
        <span class="pname">${esc(mm.name)}${mm.active ? '' : '<small>Guest</small>'}</span>
        ${state.manager ? `<span class="stepper">
          <button data-meal="${mm.id}" data-d="-1" ${n ? '' : 'disabled'} aria-label="One less meal for ${esc(mm.name)}">−</button>
          <b>${n}</b>
          <button class="add" data-meal="${mm.id}" data-d="1" aria-label="One more meal for ${esc(mm.name)}">+</button>
        </span>` : `<span class="plates" aria-label="${n} meals">${'<i></i>'.repeat(Math.min(n, 6))}<b>${n}</b></span>`}
      </li>`;
    }).join('');
    const dayTotal = perDay[state.day] || 0;

    return `
      <section>
        <div class="cal-head">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<span>${d}</span>`).join('')}</div>
        <div class="cal">${cells}</div>
        <p class="hint">Darker days had more meals. Tap a day to see who ate.</p>
      </section>
      <section>
        <h2 class="row">${dayLabel(state.day)}<small>${dayTotal} meals</small></h2>
        <ul class="list">${dayMeals || '<li class="empty">No housemates yet.</li>'}</ul>
        ${state.manager && dayMeals ? `<div class="savebar">
          <button class="primary" id="save-meals" ${dirty() ? '' : 'disabled'}>${dirty() ? `Submit meals for ${dayLabel(state.day, { day: 'numeric', month: 'short' })}` : 'No changes to submit'}</button>
          ${dirty() ? '<button class="ghost" id="discard">Discard</button>' : ''}
        </div>` : ''}
      </section>`;
  },

  money() {
    const seg = `<div class="seg" role="tablist">
      ${['expenses', 'deposits'].map(k => `<button role="tab" data-seg="${k}" aria-selected="${state.money === k}">${k === 'expenses' ? 'Expenses' : 'Deposits'}</button>`).join('')}
    </div>`;
    const group = (rows, item) => {
      const dates = [...new Set(rows.map(r => r.date))];
      return dates.map(d => `<h3>${dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short' })}</h3>
        <ul class="list">${rows.filter(r => r.date === d).map(item).join('')}</ul>`).join('');
    };
    const del = (table, id) => state.manager ? `<button class="del" data-del="${table}" data-id="${id}" aria-label="Delete">✕</button>` : '';

    if (state.money === 'deposits') {
      const total = sum(deposits, d => d.amount);
      return `${seg}
        ${state.manager ? `<form class="card form" data-form="deposits">
          <label>Amount<input name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" required placeholder="0"></label>
          <label>From<select name="member_id">${options()}</select></label>
          <label class="full">Date<input name="date" type="date" value="${today}" required></label>
          <button class="primary full">Add deposit</button>
        </form>` : ''}
        <p class="sumline">${money(total)} <span>deposited into the house fund</span></p>
        ${group(deposits, d => `<li><span class="avatar sm">${initials(nameOf(d.member_id))}</span>
          <span class="grow">${esc(nameOf(d.member_id))}</span><b class="amt">${money(d.amount)}</b>${del('deposits', d.id)}</li>`)
          || '<p class="empty">No deposits this month.</p>'}`;
    }

    return `${seg}
      ${state.manager ? `<form class="card form" data-form="expenses">
        <label>Amount<input name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" required placeholder="0"></label>
        <label>Type<select name="category">${Object.entries(CATS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>
        <label>Paid by<select name="paid_by">${options(null, true)}</select></label>
        <label>Date<input name="date" type="date" value="${today}" required></label>
        <label class="full">What was it?<input name="note" placeholder="Rice, fish, vegetables"></label>
        <button class="primary full">Add expense</button>
      </form>` : ''}
      <p class="sumline">${money(sum(expenses, e => e.amount))} <span>spent this month</span></p>
      ${group(expenses, e => `<li><i class="dot c-${e.category}"></i>
        <span class="grow">${esc(e.note || CATS[e.category].label)}<small>${CATS[e.category].label} · ${esc(nameOf(e.paid_by))}</small></span>
        <b class="amt">${money(e.amount)}</b>${del('expenses', e.id)}</li>`)
        || '<p class="empty">No expenses this month.</p>'}`;
  },

  spending() {
    const byCat = rows => Object.fromEntries(Object.keys(CATS).map(k => [k, sum(rows.filter(e => e.category === k), e => e.amount)]));
    const mob = mobiles();
    const rows = members.map(m => {
      const mine = expenses.filter(e => e.paid_by === m.id);
      const cats = byCat(mine);
      const spent = Object.values(cats).reduce((a, b) => a + b, 0);
      const deposited = sum(deposits.filter(d => d.member_id === m.id), d => d.amount);
      return { m, mine, cats, spent, deposited, total: spent + deposited };
    }).sort((a, b) => b.total - a.total);
    const grand = rows.reduce((s, r) => s + r.total, 0);
    const fundPaid = sum(expenses.filter(e => !e.paid_by), e => e.amount);

    const people = rows.filter(r => r.total).map(r => {
      const dates = [...new Set(r.mine.map(e => e.date))].sort().reverse();
      const detail = dates.map(d => `<h3>${dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short' })}</h3>
        <ul class="list">${r.mine.filter(e => e.date === d).map(e => `<li><i class="dot c-${e.category}"></i>
          <span class="grow">${esc(e.note || CATS[e.category].label)}<small>${CATS[e.category].label}</small></span>
          <b class="amt">${money(e.amount)}</b></li>`).join('')}</ul>`).join('');
      return `<details class="person spend">
        <summary>
          <span class="avatar">${initials(r.m.name)}</span>
          <span class="pname">${esc(r.m.name)}${r.m.active ? '' : '<small>Guest</small>'}${mob[r.m.id] || mob[r.m.name] ? `<small>${esc(mob[r.m.id] || mob[r.m.name])}</small>` : ''}</span>
          <span class="bal"><b>${money(r.total)}</b><small>total spent</small></span>
        </summary>
        <dl class="break">
          ${Object.keys(CATS).map(k => `<div><dt>${CATS[k].label}</dt><dd><b>${money(r.cats[k])}</b></dd></div>`).join('')}
          <div><dt>Deposited into fund</dt><dd><b>${money(r.deposited)}</b></dd></div>
          <div class="total"><dt>Total spent</dt><dd><b>${money(r.total)}</b></dd></div>
        </dl>
        ${detail || '<p class="hint">Nothing paid by this member this month.</p>'}
      </details>`;
    }).join('');

    return `<p class="sumline">${money(grand)} <span>spent by members this month</span></p>
      ${people || '<p class="empty">No member spending recorded this month.</p>'}
      ${people ? '<p class="hint">Tap a name for every expense they paid, with a category breakdown.</p>' : ''}
      ${fundPaid ? `<p class="hint">Another ${money(fundPaid)} was paid from the house fund and isn't attributed to one member.</p>` : ''}`;
  },

  members() {
    const mob = mobiles();
    const live = members.filter(m => m.active);
    const guests = members.filter(m => !m.active);
    const editing = state.sheet && state.sheet !== 'new' ? members.find(m => m.id === state.sheet) : null;

    const card = m => {
      const num = mob[m.id] || mob[m.name] || '';
      return `<li class="mcard" data-edit-member="${m.id}">
        <button class="mwho" data-edit-member="${m.id}" aria-label="Edit ${esc(m.name)}">
          <span class="avatar ${m.active ? '' : 'guest'}">${initials(m.name)}</span>
          <span class="who"><b>${esc(m.name)}</b><small>${num ? esc(num) : 'No mobile yet'}</small></span>
        </button>
        <button class="pill ${m.active ? 'on' : 'off'}" data-bills="${m.id}" aria-pressed="${!!m.active}"
          aria-label="${m.active ? 'Bills included for' : 'Meals only for'} ${esc(m.name)}. Tap to change.">
          ${m.active ? '● Bills included' : '○ Meals only'}</button>
        <button class="more" data-edit-member="${m.id}" aria-label="Options for ${esc(m.name)}">⋮</button>
      </li>`;
    };

    const group = (label, rows) => rows.length ? `<section class="mgroup">
      <h3>${label} <span>· ${rows.length}</span></h3>
      <ul class="mcards">${rows.map(card).join('')}</ul>
    </section>` : '';

    const sheet = state.sheet ? `<div class="sheet-wrap" id="sheet-wrap">
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
        <span class="grab" aria-hidden="true"></span>
        <form class="sheet-form" data-form="${editing ? 'member-edit' : 'members'}">
          <h2 id="sheet-title">${editing ? 'Edit member' : 'Add member'}</h2>
          <label>Name<input name="name" value="${editing ? esc(editing.name) : ''}" required autocomplete="name"
            ${editing ? '' : 'autofocus'}></label>
          <label>Mobile<input name="mobile" type="tel" inputmode="tel" placeholder="01XXX-XXXXXX"
            value="${editing ? esc(mob[editing.id] || mob[editing.name] || '') : ''}" autocomplete="tel"></label>
          <label>Rent share<input name="rent_share" type="number" min="0" step="1" inputmode="numeric"
            value="${editing ? editing.rent_share : 0}"></label>
          <label class="switch"><input type="checkbox" name="active" ${!editing || editing.active ? 'checked' : ''}>
            <span>Include in bills<small>Off = guest, pays for meals only</small></span></label>
          <button class="primary wide">${editing ? 'Save member' : 'Add member'}</button>
          ${editing ? `<button type="button" class="danger" data-del-member="${editing.id}">Delete ${esc(editing.name)}</button>` : ''}
          <button type="button" class="ghost wide" id="close-sheet">Cancel</button>
        </form>
      </div>
    </div>` : '';

    return `
      <div class="mhead">
        <div>
          <h2>Members</h2>
          <p class="sub">${members.length} ${members.length === 1 ? 'person' : 'people'} · ${live.length} share bills</p>
        </div>
        <button class="add-fab" data-add-member aria-label="Add member">+</button>
      </div>

      ${group('Living here', live)}
      ${group('Guests', guests)}
      ${members.length ? '' : '<p class="empty">No members yet. Add the people in this mess.</p>'}

      <button class="add-wide" data-add-member><b>+</b> Add member</button>
      <p class="hint">"Bills included" decides who shares rent, utility bills and other costs. Guests still have meals — tap their meal count on the Meals tab.</p>
      ${sheet}`;
  },

  login() {
    return `<form class="card form login" id="login">
      <h2 class="full">Manager sign in</h2>
      <p class="hint full">Only the mess manager can add or change entries. Everyone else can view without signing in.</p>
      <label class="full">Email<input name="email" type="email" required autocomplete="username" ${DEMO ? 'value="manager@demo"' : ''}></label>
      <label class="full">Password<input name="password" type="password" required autocomplete="current-password" ${DEMO ? 'value="demo"' : ''}></label>
      <button class="primary full">Sign in</button>
      <button type="button" class="ghost full" id="cancel">Back to the house</button>
    </form>`;
  },
};

// ---------- render ----------

function render() {
  const ledger = state.screen === 'ledger';
  document.body.classList.toggle('flow', !ledger);
  if (!ledger) {
    const view = flowViews[state.screen];
    if (!view) { state.screen = 'welcome'; }
    $('#app').innerHTML = (flowViews[state.screen] ?? flowViews.welcome)();
    $('#monthbar').hidden = true;
    $('#nav').hidden = true;
    document.body.classList.toggle('sheet-open', !!state.dialog);
    paintQR();
    document.querySelectorAll('form[data-form="set-password"], form[data-form="accept-invite"]').forEach(updateChecks);
    return;
  }
  renderLedger();
}

function renderLedger() {
  const tabs = Object.keys(TABS).filter(t => t !== 'members' || state.manager);
  if (!tabs.includes(state.tab)) state.tab = 'overview';
  const [y, m] = state.month.split('-').map(Number);
  const house = ctx?.mess?.houseName || HOUSE_NAME;

  $('#house').textContent = house;
  if (mode === 'local') {
    const badge = state.manager ? 'Manager' : 'Member';
    $('#role').innerHTML = `<span class="badge">${badge}</span><button class="iconbtn" id="open-settings" aria-label="Mess settings">${gearIcon}</button>`;
  } else {
    $('#role').innerHTML = state.email
      ? `${state.manager ? '<span class="badge">Manager</span>' : ''}<button class="link" id="signout">Sign out</button>`
      : `<button class="link" id="signin">Manager sign in</button>`;
  }
  $('#monthbar').innerHTML = `<button data-shift="-1" aria-label="Previous month"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
    <span>${new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
    <button data-shift="1" aria-label="Next month"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg></button>`;
  $('#monthbar').hidden = state.login || state.tab === 'members';
  $('#nav').hidden = state.login;
  $('#nav').innerHTML = tabs.map(t =>
    `<button data-tab="${t}" ${t === state.tab ? 'aria-current="page"' : ''}>${TABS[t]}</button>`).join('');
  $('#app').innerHTML = views[state.login ? 'login' : state.tab]();
  document.body.classList.toggle('sheet-open', !!state.sheet || !!state.dialog);
}

// ---------- monthly PDF report ----------

const loadScript = src => (loadScript[src] ??= new Promise((ok, fail) =>
  document.head.append(Object.assign(document.createElement('script'), { src, onload: ok, onerror: () => fail(new Error(`Couldn't load ${src}`)) }))));
const fontBase64 = async file => {
  const bytes = new Uint8Array(await (await fetch(`vendor/fonts/${file}`)).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

async function downloadReport() {
  toast('Preparing report…');
  await loadScript('vendor/jspdf.umd.min.js');
  await loadScript('vendor/jspdf.plugin.autotable.min.js');
  const [{ buildReport }, regular, bold] = await Promise.all([
    import('./report.js'), fontBase64('HindSiliguri-Regular.ttf'), fontBase64('HindSiliguri-SemiBold.ttf')]);

  const local = mode === 'local' ? ctx : null;
  const mess = local?.mess;
  const managers = mess
    ? mess.managers.filter(x => x.status === 'active').map(x => ({ name: x.name, email: x.email, role: x.role }))
    : (state.email ? [{ name: state.memberName || '', email: state.email, role: 'manager' }] : []);
  const house = mess?.houseName || HOUSE_NAME;

  const doc = buildReport(window.jspdf.jsPDF, { regular, bold }, {
    house,
    messId: mess?.code,
    manager: state.email,
    managerName: local?.memberName || '',
    managers,
    month: state.month, currency: CURRENCY, members, meals, expenses, deposits,
  });
  const file = `${house} report ${state.month}.pdf`.replace(/[^\w.-]+/g, '-');

  // In the APK: save to the app's cache, then open Android's share sheet (Files, Drive, WhatsApp…)
  const P = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins;
  if (P?.Filesystem && P?.Share) {
    const { uri } = await P.Filesystem.writeFile({ path: file, data: doc.output('datauristring').split(',')[1], directory: 'CACHE' });
    toast('Report ready');
    await P.Share.share({ title: file, files: [uri], dialogTitle: 'Save or send the report' });
  } else {
    doc.save(file);
    toast('Report downloaded');
  }
}

// ---------- events ----------

function openDialog(kind) {
  state.dialog = { kind };
  render();
}

async function flowAction(action, btn) {
  setBusy(true);
  try {
  switch (action) {
    case 'open-mail':
      try { location.href = 'mailto:'; } catch {}
      toast('Open your email app and tap the invite link.');
      break;
    case 'resend':
      try {
        const pending = store.pendingCreate() || store.load().pending;
        if (pending?.remote && pending?.kind === 'create') {
          const mail = await sendInviteEmail({ email: pending.email, inviteLink: store.createInviteLink(pending.token), messName: pending.houseName, role: 'owner', invitedBy: pending.yourName });
          toast(mail?.ok ? 'Invite email sent again' : 'Email not sent — copy the invite link below');
        } else {
          store.resendCreateInvite(); render(); toast('Invite sent again');
        }
      }
      catch (e) { toast(e.message || e.error_description || String(e), 'error'); }
      break;
    case 'open-invite': {
      const token = btn?.dataset?.token;
      try {
        if (token) {
          try {
            store.beginInvite(token); state.dialog = null; state.screen = 'invite';
          } catch (e) {
            if (!DEMO && PUBLIC_BACKEND_READY) {
              const { data, error } = await liveSb.rpc('get_invite', { p_token: token });
              if (error) throw error;
              store.setPendingRemote({ kind: data.kind === 'owner' ? 'create' : 'manager', remote: true, token, messId: data.mess_id, email: data.email, invite: { email: data.email, name: data.name, invitedBy: data.invited_by, token, expiresAt: Date.parse(data.expires_at) }, houseName: data.mess_name, mess: { id: data.mess_id, name: data.mess_name, houseName: data.mess_name } });
              state.dialog = null; state.screen = data.kind === 'owner' ? 'password' : 'invite';
            } else throw e;
          }
        }
        else if (store.pendingCreate() || store.load().pending?.kind === 'create') state.screen = 'password';
        state.flowError = '';
        render();
      } catch (e) { toast(e.message || e.error_description || String(e), 'error'); }
      break;
    }
    case 'copy-own-invite': {
      const p = store.pendingCreate();
      if (p) await copyText(store.createInviteLink(p.token));
      break;
    }
    case 'change-email':
      store.clearPending(); state.screen = 'create'; state.flowError = ''; render();
      break;
    case 'open-live':
      setLiveLinked(true);
      await startLive();
      break;
    case 'toggle-key': {
      const form = btn?.closest('form');
      const input = form?.querySelector('[name="key"]');
      if (input) {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? 'hide' : 'show';
      }
      break;
    }
    case 'create-instead':
      store.clearPending(); state.screen = 'create'; state.flowError = ''; render();
      break;
    case 'pick-continue':
      if (!state.pick) return;
      try {
        const c = store.pickMember(state.pick);
        adoptLocal(c);
        state.screen = 'ledger'; state.tab = 'overview'; state.pick = null;
        await load();
        toast(`Welcome, ${c.memberName}`);
      } catch (e) { state.flowError = e.message; render(); }
      break;
    case 'pick-back':
      state.screen = 'join'; state.flowError = ''; render();
      break;
    case 'share-invite':
      if (ctx) await shareText(`Join ${ctx.mess.houseName} on House Ledger\nMess ID: ${ctx.mess.code}\nJoin password: ${ctx.mess.joinPassword}\n\n${joinLink(ctx.mess)}`);
      break;
    case 'new-password':
      if (!ctx) return;
      try {
        let pw;
        if (ctx.mess.remote && !DEMO && PUBLIC_BACKEND_READY) {
          const { data, error } = await liveSb.rpc('regenerate_join_password', { p_mess_id: ctx.mess.id });
          if (error) throw error;
          pw = data.join_password;
          ctx.mess.joinPassword = pw;
          store.update(d => { if (d.messes[ctx.mess.id]) d.messes[ctx.mess.id].joinPassword = pw; });
        } else {
          pw = store.regenerateJoinPassword(ctx.mess.id);
          refreshCtx();
        }
        await copyText(pw);
        render();
        toast(`New join password: ${pw}`);
      } catch (e) { toast(e.message || e.error_description || String(e), 'error'); }
      break;

    case 'remove-member': {
      if (!ctx || !btn?.dataset?.id) return;
      const id = btn.dataset.id;
      if (!confirm('Remove this member? Their meals and deposits will be removed too.')) return;
      try {
        await q(sb.from('members').delete().eq('id', id));
        refreshCtx();
        render();
        toast('Member removed');
      } catch (e) { toast(e.message, 'error'); }
      break;
    }
    case 'open-manager-invite':
      try {
        store.beginInvite(btn.dataset.token);
        state.dialog = null; state.screen = 'invite'; state.flowError = '';
        render();
      } catch (e) { toast(e.message, 'error'); }
      break;
    case 'revoke-invite':
      if (!ctx) return;
      try { store.revokeInvite(ctx.mess.id, btn.dataset.token); refreshCtx(); render(); toast('Invite revoked'); }
      catch (e) { toast(e.message, 'error'); }
      break;
    case 'notifications':
      toast('Notifications arrive with the public backend.');
      break;
    case 'leave-mess':
      if (!ctx) return;
      if (!confirm(`Leave ${ctx.mess.houseName}?`)) return;
      try {
        if (ctx.mess.remote && !DEMO && PUBLIC_BACKEND_READY) {
          const email = (state.email || '').toLowerCase();
          if (ctx.role === 'member' || !email) {
            store.signOutLocal();
            toast('You left the mess'); showWelcome();
            break;
          }
          if (ctx.role === 'owner') {
            const { data: others, error: oErr } = await liveSb.from('managers').select('email,joined_at,role').eq('mess_id', ctx.mess.id).eq('status','active').neq('email', email);
            if (oErr) throw oErr;
            if (!others || !others.length) throw new Error("You're the only manager. Invite another manager first, or delete the mess.");
            const next = others.sort((a,b)=> (a.joined_at||'').localeCompare(b.joined_at||''))[0];
            const { error: upErr } = await liveSb.from('managers').update({ role: 'owner' }).eq('mess_id', ctx.mess.id).eq('email', next.email);
            if (upErr) throw upErr;
          }
          const { error: delErr } = await liveSb.from('managers').delete().eq('mess_id', ctx.mess.id).eq('email', email);
          if (delErr) throw delErr;
          store.signOutLocal(); try { await liveSb.auth.signOut(); } catch {}
          toast('You left the mess'); showWelcome();
        } else {
          store.leaveMess(); toast('You left the mess'); showWelcome();
        }
      } catch (e) { toast(e.message || e.error_description || String(e), 'error'); }
      break;
    case 'delete-mess':
      if (!ctx) return;
      if (!confirm(`Delete ${ctx.mess.houseName} and all its data? This cannot be undone.`)) return;
      try {
        if (ctx.mess.remote && !DEMO && PUBLIC_BACKEND_READY) {
          const { error } = await liveSb.from('messes').delete().eq('id', ctx.mess.id);
          if (error) throw error;
          store.signOutLocal(); try { await liveSb.auth.signOut(); } catch {}
          toast('Mess deleted'); showWelcome();
        } else {
          store.deleteMess(ctx.mess.id); toast('Mess deleted'); showWelcome();
        }
      } catch (e) { toast(e.message || e.error_description || String(e), 'error'); }
      break;
    case 'signout':
      await doSignOut();
      break;
    case 'forgot-password':
      toast('Password reset arrives with email delivery. Ask another manager for a new invite.');
      break;
    case 'decline-invite':
      store.clearPending(); showWelcome();
      break;
    default:
      break;
  }
  } finally { setBusy(false); }
}

document.addEventListener('click', async e => {
  if (e.target.id === 'sheet-wrap') { state.sheet = null; render(); return; }
  if (e.target.id === 'dialog-wrap') { state.dialog = null; render(); return; }

  const b = e.target.closest('button');
  if (!b) {
    const card = e.target.closest('.mcard');
    if (card) { state.sheet = card.dataset.editMember; render(); return; }
    const dlgRow = e.target.closest('[data-dialog]');
    if (dlgRow) { openDialog(dlgRow.dataset.dialog); return; }
    return;
  }

  const d = b.dataset;
  if (d.nav) { nav(d.nav); return; }
  if (d.action) { await flowAction(d.action, b); return; }
  if (d.pick) { state.pick = d.pick; render(); return; }
  if (d.copy) { await copyText(d.copy); return; }
  if (d.dialog) { openDialog(d.dialog); return; }
  if (d.closeDialog !== undefined) { state.dialog = null; render(); return; }
  if (b.id === 'open-settings') {
      state.settingsBack = state.tab; state.screen = 'settings';
      if (ctx?.mess?.remote && !DEMO && PUBLIC_BACKEND_READY) {
        try {
          const [mgrRes, messRes] = await Promise.all([
            liveSb.from('managers').select('email,name,role,status').eq('mess_id', ctx.mess.id),
            liveSb.from('messes').select('id,name,code,owner_email').eq('id', ctx.mess.id).single(),
          ]);
          if (messRes.data) { ctx.mess.houseName = messRes.data.name; ctx.mess.code = messRes.data.code; ctx.mess.ownerEmail = messRes.data.owner_email; }
          if (mgrRes.data) ctx.mess.managers = mgrRes.data.map(m => ({ email:m.email, name:m.name, role:m.role, status:m.status }));
          store.update(d => { if (d.messes[ctx.mess.id]) Object.assign(d.messes[ctx.mess.id], { houseName: ctx.mess.houseName, code: ctx.mess.code, ownerEmail: ctx.mess.ownerEmail, managers: ctx.mess.managers }); });
        } catch {}
      }
      render(); scrollTo(0, 0); return; }

  if (d.tab) { state.sheet = null; state.tab = location.hash = d.tab; render(); scrollTo(0, 0); }
  else if (d.seg) { state.money = d.seg; render(); }
  else if (d.day) { if (d.day !== state.day && leaveDay()) { state.day = d.day; state.draft = {}; render(); } }
  else if (d.shift) {
    if (!leaveDay()) return;
    state.draft = {};
    const [y, m] = state.month.split('-').map(Number);
    state.month = localDate(new Date(y, m - 1 + Number(d.shift), 1)).slice(0, 7);
    state.day = today.startsWith(state.month) ? today : `${state.month}-01`;
    await load();
  } else if (d.meal) {
    const count = Math.max(0, (state.draft[d.meal] ?? savedMeals(d.meal)) + Number(d.d));
    if (count === savedMeals(d.meal)) delete state.draft[d.meal]; else state.draft[d.meal] = count;
    render();
  } else if (b.id === 'save-meals') {
    const rows = Object.entries(state.draft).map(([member_id, count]) => ({ member_id, date: state.day, count }));
    await q(sb.from('meals').upsert(rows, { onConflict: 'member_id,date' }));
    state.draft = {};
    await load();
    toast('Meals submitted');
  } else if (b.id === 'discard') { state.draft = {}; render(); }
  else if ('addMember' in d) { state.sheet = 'new'; render(); }
  else if (d.editMember) { state.sheet = d.editMember; render(); }
  else if (b.id === 'close-sheet') { state.sheet = null; render(); }
  else if (d.bills) {
    const m = members.find(x => x.id === d.bills);
    if (!m) return;
    await q(sb.from('members').update({ active: !m.active }).eq('id', m.id));
    await load();
    toast(m.active ? `${m.name} is now a guest — meals only` : `${m.name} now shares bills`);
  }
  else if (d.delMember) {
    const m = members.find(x => x.id === d.delMember);
    if (!confirm(`Delete ${m?.name ?? 'this member'}? Their meals and deposits will be removed too.`)) return;
    await q(sb.from('members').delete().eq('id', d.delMember));
    const mob = mobiles(); delete mob[d.delMember]; saveMobiles(mob);
    if (state.sheet === d.delMember) state.sheet = null;
    await load(); toast('Member deleted');
  } else if (d.del) {
    if (!confirm('Delete this entry?')) return;
    await q(sb.from(d.del).delete().eq('id', d.id));
    await load();
    toast('Deleted');
  } else if (b.id === 'signin') { state.sheet = null; state.login = true; render(); }
  else if (b.id === 'cancel') { state.login = false; render(); }
  else if (b.id === 'signout') { await doSignOut(); }
  else if (b.id === 'report') {
    b.disabled = true;
    try { await downloadReport(); } catch (err) { if (!/cancel/i.test(err?.message)) toast(`Couldn't create the report: ${err?.message ?? err}`, 'error'); }
    finally { b.disabled = false; }
  }
});

document.addEventListener('input', e => {
  const form = e.target.closest('form[data-form="set-password"], form[data-form="accept-invite"], form[data-form="change-password"]');
  if (form && e.target.name === 'password') updateChecks(form);
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (state.dialog) { state.dialog = null; render(); }
    else if (state.sheet) { state.sheet = null; render(); }
  }
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const kind = form.dataset.form;
  const row = Object.fromEntries(new FormData(form));

  const fail = msg => { state.flowError = msg; render(); };
  setBusy(true);
  try {

  if (kind === 'create') {
    const house = String(row.house || '').trim();
    const name = String(row.name || '').trim();
    const email = String(row.email || '').trim();
    if (house.length < 2) return fail('Give the house a name with at least 2 characters.');
    if (!name) return fail('Enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Enter a valid email address.');
    try {
      if (!DEMO && PUBLIC_BACKEND_READY) {
        const { data, error } = await liveSb.rpc('begin_create_mess', { p_house_name: house, p_owner_name: name, p_email: email });
        if (error) throw error;
        store.setPendingRemote({
          kind: 'create', remote: true,
          houseName: data.house_name, yourName: data.owner_name, email: data.email,
          code: data.code, joinPassword: data.join_password, token: data.invite_token,
          messId: data.mess_id, memberId: data.member_id, expiresAt: Date.parse(data.expires_at),
        });
        const mail = await sendInviteEmail({ email: data.email, inviteLink: store.createInviteLink(data.invite_token), messName: data.house_name, role: 'owner', invitedBy: data.owner_name });
        if (mail?.ok) toast('Invite email sent');
      } else {
        store.startCreate({ houseName: house, yourName: name, email });
      }
      state.screen = 'check'; state.flowError = '';
      render(); scrollTo(0, 0);
    } catch (err) { fail(err.message || err.error_description || String(err)); }
    return;
  }

  if (kind === 'set-password') {
    const p = store.pendingCreate() || store.load().pending;
    if (!p || p.kind !== 'create') { showWelcome(); return; }
    const pw = String(row.password || '');
    const problems = passwordProblems(pw, p.email);
    if (problems.length) return fail(problems[0]);
    if (pw !== row.confirm) return fail("Those passwords don't match.");
    try {
      if (p.remote && !DEMO && PUBLIC_BACKEND_READY) {
        const { error: signUpErr } = await liveSb.auth.signUp({ email: p.email, password: pw });
        if (signUpErr) {
          // if user already exists (e.g. retried), try sign in
          const { error: signInErr } = await liveSb.auth.signInWithPassword({ email: p.email, password: pw });
          if (signInErr) throw signUpErr;
        } else {
          // some projects require sign-in after sign-up; ensure session
          const { data: sess } = await liveSb.auth.getSession();
          if (!sess?.session) {
            const { error: si } = await liveSb.auth.signInWithPassword({ email: p.email, password: pw });
            if (si) throw si;
          }
        }
        const { data, error } = await liveSb.rpc('complete_create_mess', { p_token: p.token });
        if (error) throw error;
        const c = store.saveRemoteSession({
          mess: { id: data.mess_id, name: data.mess_name, code: data.code, joinPassword: p.joinPassword, owner_email: p.email },
          role: 'owner', email: p.email, memberId: data.member_id, memberName: data.member_name,
        });
        adoptLocal(c);
        sb = remoteClient(liveSb, c.mess.id);
        ctx = c;
      } else {
        const record = await store.hashPassword(pw);
        const c = store.completeCreate(record);
        adoptLocal(c);
      }
      state.screen = 'ready';
      state.flowError = '';
      render();
      scrollTo(0, 0);
    } catch (err) { fail(err.message || err.error_description || String(err)); }
    return;
  }

  if (kind === 'join') {
    const code = String(row.code || '').trim();
    const key = String(row.key || '').trim();
    if (!code || !key) return fail('Enter both codes.');
    try {
      if (!DEMO && PUBLIC_BACKEND_READY) {
        const { data, error } = await liveSb.rpc('join_mess', { p_code: code, p_join_password: key });
        if (error) throw error;
        store.setPendingRemote({ kind: 'join', remote: true, messId: data.mess_id, mess: { id: data.mess_id, name: data.name, code: data.code, members: data.members } });
      } else {
        store.joinMess(code, key);
      }
      state.pick = null;
      state.joinPrefill = null;
      state.screen = 'pick';
      state.flowError = '';
      render();
      scrollTo(0, 0);
    } catch (err) { fail(err.message || err.error_description || String(err)); }
    return;
  }

  if (kind === 'quick-member') {
    if (!ctx) return;
    const name = String(row.name || '').trim();
    if (!name) return fail('Enter a name.');
    try {
      await q(sb.from('members').insert({
        name,
        mobile: String(row.mobile || '').trim(),
        active: row.guest !== 'on',
      }));
      refreshCtx();
      state.flowError = '';
      render();
    } catch (err) { fail(err.message); }
    return;
  }

  if (kind === 'local-signin') {
    const email = String(row.email || '').trim();
    const pw = String(row.password || '');
    try {
      if (!DEMO && PUBLIC_BACKEND_READY) {
        const { error } = await liveSb.auth.signInWithPassword({ email, password: pw });
        if (error) throw error;
        const { data: mgr, error: mErr } = await liveSb.from('managers').select('email,mess_id,role,name,status').eq('email', email.toLowerCase()).eq('status', 'active').maybeSingle();
        if (mErr) throw mErr;
        if (!mgr) throw new Error('No manager account uses that email.');
        const { data: mess, error: messErr } = await liveSb.from('messes').select('id,name,code,owner_email').eq('id', mgr.mess_id).single();
        if (messErr) throw messErr;
        let memberId = null, memberName = mgr.name || email.split('@')[0];
        const { data: mm } = await liveSb.from('mess_members').select('member_id,display_name').eq('mess_id', mess.id).eq('email', email.toLowerCase()).maybeSingle();
        if (mm) { memberId = mm.member_id; memberName = mm.display_name || memberName; }
        if (!memberId) {
          const { data: mem } = await liveSb.from('members').select('id,name').eq('mess_id', mess.id).ilike('name', memberName).limit(1).maybeSingle();
          if (mem) memberId = mem.id;
        }
        const c = store.saveRemoteSession({
          mess: { id: mess.id, name: mess.name, code: mess.code, owner_email: mess.owner_email },
          role: mgr.role === 'owner' ? 'owner' : 'manager', email: email.toLowerCase(), memberId, memberName,
        });
        adoptLocal(c);
        state.screen = 'ledger'; state.tab = 'overview';
        await load();
        toast(`Signed in to ${c.mess.houseName}`);
      } else {
        const hit = store.findManagerSignIn(email);
        if (!(await store.checkPassword(pw, hit.record))) throw new Error('That password is not right.');
        const c = store.setCurrentManager(hit.mess.id, email);
        adoptLocal(c);
        state.screen = 'ledger'; state.tab = 'overview';
        await load();
        toast(`Signed in to ${c.mess.houseName}`);
      }
    } catch (err) { fail(err.message || err.error_description || String(err)); }
    return;
  }

  if (kind === 'live-login') {
    const email = String(row.email || '').trim().toLowerCase();
    try {
      const { error } = await liveSb.auth.signInWithPassword({ email, password: String(row.password || '') });
      if (error) throw error;
      setLiveLinked(true);
      await startLive();
    } catch (err) { fail(err.message); }
    return;
  }

  if (kind === 'accept-invite') {
    const pm = store.pendingManagerInvite() || store.load().pending;
    if (!pm || (pm.kind !== 'manager' && !pm.invite)) { showWelcome(); return; }
    const inviteEmail = pm.invite?.email || pm.email;
    const pw = String(row.password || '');
    const problems = passwordProblems(pw, inviteEmail);
    if (problems.length) return fail(problems[0]);
    if (pw !== row.confirm) return fail("Those passwords don't match.");
    if (!String(row.name || '').trim()) return fail('Enter your name.');
    try {
      if (pm.remote && !DEMO && PUBLIC_BACKEND_READY) {
        const { error: signUpErr } = await liveSb.auth.signUp({ email: inviteEmail, password: pw });
        if (signUpErr) {
          const { error: signInErr } = await liveSb.auth.signInWithPassword({ email: inviteEmail, password: pw });
          if (signInErr) throw signUpErr;
        } else {
          const { data: sess } = await liveSb.auth.getSession();
          if (!sess?.session) {
            const { error: si } = await liveSb.auth.signInWithPassword({ email: inviteEmail, password: pw });
            if (si) throw si;
          }
        }
        const token = pm.token || pm.invite?.token;
        const { data, error } = await liveSb.rpc('accept_manager_invite', { p_token: token, p_name: String(row.name || '').trim() });
        if (error) throw error;
        const c = store.saveRemoteSession({
          mess: { id: data.mess_id, name: data.mess_name, code: data.code, owner_email: '' },
          role: data.role || 'manager', email: inviteEmail, memberId: data.member_id, memberName: data.member_name,
        });
        adoptLocal(c);
        state.screen = 'ledger'; state.tab = 'overview';
        await load();
        toast(`Welcome to ${c.mess.houseName}`);
      } else {
        const record = await store.hashPassword(pw);
        const c = await store.acceptManagerInvite(record, row.name);
        adoptLocal(c);
        state.screen = 'ledger'; state.tab = 'overview';
        await load();
        toast(`Welcome to ${c.mess.houseName}`);
      }
    } catch (err) { fail(err.message || err.error_description || String(err)); }
    return;
  }

  if (kind === 'add-manager') {
    if (!ctx) return;
    const email = String(row.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      state.dialog = { kind: 'manager', email, error: 'Enter a valid email address.' };
      render();
      return;
    }
    try {
      let invite;
      if (ctx.mess.remote && !DEMO && PUBLIC_BACKEND_READY) {
        const { data, error } = await liveSb.rpc('invite_manager', { p_mess_id: ctx.mess.id, p_email: email });
        if (error) throw error;
        invite = { token: data.token, email: data.email };
        const mail = await sendInviteEmail({ email: data.email, inviteLink: store.createInviteLink(data.token), messName: ctx.mess.houseName, role: 'manager', invitedBy: state.memberName || state.email || '' });
        if (mail?.ok) toast('Invite email sent');
        else toast('Invite created (email not sent — copy the link)');
      } else {
        invite = store.inviteManager(ctx.mess.id, email, state.memberName || state.email || '');
        refreshCtx();
        toast('Invite created');
      }
      state.dialog = { kind: 'invite-result', token: invite.token, email: invite.email };
      render();
    } catch (err) {
      state.dialog = { kind: 'manager', email, error: err.message || err.error_description || String(err) };
      render();
    }
    return;
  }

  if (kind === 'change-password') {
    const pw = String(row.password || '');
    const email = form.dataset.email || state.email || '';
    const problems = passwordProblems(pw, email);
    if (problems.length) { state.dialog = { kind: 'password', error: problems[0] }; render(); return; }
    if (pw !== row.confirm) { state.dialog = { kind: 'password', error: "Those passwords don't match." }; render(); return; }
    try {
      store.changePassword(email, await store.hashPassword(pw));
      state.dialog = null;
      render();
      toast('Password changed');
    } catch (err) { state.dialog = { kind: 'password', error: err.message }; render(); }
    return;
  }

  if (kind === 'rename-house') {
    if (!ctx) return;
    try {
      if (ctx.mess.remote && !DEMO && PUBLIC_BACKEND_READY) {
        const { error } = await liveSb.rpc('rename_mess', { p_mess_id: ctx.mess.id, p_name: row.house });
        if (error) throw error;
        ctx.mess.houseName = String(row.house || '').trim();
        store.update(d => { if (d.messes[ctx.mess.id]) d.messes[ctx.mess.id].houseName = ctx.mess.houseName; });
      } else {
        store.renameMess(ctx.mess.id, row.house);
        refreshCtx();
      }
      state.dialog = null;
      render();
      toast('House name saved');
    } catch (err) { state.dialog = { kind: 'house', error: err.message || err.error_description || String(err) }; render(); }
    return;
  }

  if (form.id === 'login') {
    await q(liveSb.auth.signInWithPassword({ email: String(row.email || '').trim().toLowerCase(), password: String(row.password || '') }));
    return;
  }

  // ----- existing ledger forms -----
  const table = kind;
  if ('amount' in row) row.amount = Number(row.amount);
  if ('rent_share' in row) row.rent_share = Number(row.rent_share) || 0;
  if (table === 'expenses') { row.paid_by ||= null; row.note ||= null; }
  if (table === 'members' || table === 'member-edit') {
    row.active = row.active === 'on';
    const mob = mobiles();
    const key = table === 'member-edit' ? state.sheet : row.name;
    if (row.mobile) mob[key] = row.mobile; else delete mob[key];
    saveMobiles(mob);
    if (mode === 'live' && !DEMO) delete row.mobile; // no mobile column in the live database yet
  }
  if (table === 'member-edit') {
    const id = state.sheet;
    await q(sb.from('members').update(row).eq('id', id));
    state.sheet = null;
    await load(); toast('Member saved');
    return;
  }
  await q(sb.from(table).insert(row));
  state.sheet = null;
  await load();
  toast(table === 'members' ? `${row.name} added` : table === 'expenses' ? 'Expense added' : 'Deposit added');
  } finally { setBusy(false); }
});

// ---------- auth: signed-in managers can edit, everyone else views (live house) ----------

let lastUser = 0; // sentinel so the first (signed-out) event still runs
async function onSession(session) {
  if (mode !== 'live') return;
  const id = session?.user.id ?? null;
  if (id === lastUser && id !== 0) return; // ignore token refreshes
  lastUser = id ?? 0;
  state.email = session?.user.email?.toLowerCase() ?? null;
  state.manager = !!state.email && (await q(liveSb.from('managers').select('email').eq('email', state.email))).length > 0;
  if (state.email && !state.manager) toast(`${state.email} isn't a manager of this house.`, 'error');
  if (state.manager) toast('Signed in as manager');
  state.login = false;
  await load();
}
// supabase-js holds a lock during this callback; querying inside it deadlocks, so run after it returns
liveSb.auth.onAuthStateChange((_event, session) => { setTimeout(() => onSession(session)); });

// ---------- deep links ----------

function parseDeepLink(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const parts = u.pathname.split('/').filter(Boolean);
  if (u.host === 'invite' || parts[0] === 'invite') {
    const token = u.host === 'invite' ? parts[0] : parts[1];
    if (token) return { kind: 'invite', token };
  }
  if (u.host === 'join' || parts[0] === 'join') {
    const code = u.searchParams.get('code');
    const key = u.searchParams.get('key') || u.searchParams.get('password') || '';
    if (code) return { kind: 'join', code, key };
  }
  const invite = u.searchParams.get('invite');
  if (invite) return { kind: 'invite', token: invite };
  return null;
}

async function handleDeepLink(raw) {
  const parsed = parseDeepLink(raw);
  if (!parsed) return false;
  if (parsed.kind === 'join') {
    state.joinPrefill = { code: parsed.code, key: parsed.key };
    state.screen = 'join'; state.flowError = '';
    render();
    return true;
  }
  try {
    const found = store.beginInvite(parsed.token);
    state.screen = found.kind === 'create' ? 'password' : 'invite';
    state.flowError = '';
    render();
  } catch (e) {
    if (!DEMO && PUBLIC_BACKEND_READY) {
      try {
        const { data, error } = await liveSb.rpc('get_invite', { p_token: parsed.token });
        if (error) throw error;
        store.setPendingRemote({ kind: data.kind === 'owner' ? 'create' : 'manager', remote: true, token: parsed.token, messId: data.mess_id, email: data.email, invite: { email: data.email, name: data.name, invitedBy: data.invited_by, token: parsed.token, expiresAt: Date.parse(data.expires_at) }, houseName: data.mess_name, mess: { id: data.mess_id, name: data.mess_name, houseName: data.mess_name } });
        state.screen = data.kind === 'owner' ? 'password' : 'invite';
        state.flowError = '';
        render();
        return true;
      } catch (e2) { toast(e2.message || e.message, 'error'); showWelcome(); return true; }
    }
    toast(e.message, 'error'); showWelcome();
  }
  return true;
}

async function launchDeepLink() {
  const CapApp = window.Capacitor?.Plugins?.App;
  if (CapApp?.getLaunchUrl) {
    try { const r = await CapApp.getLaunchUrl(); if (r?.url) return r.url; } catch {}
  }
  return location.href;
}

function handleBack() {
  if (state.dialog) { state.dialog = null; render(); return; }
  if (state.sheet) { state.sheet = null; render(); return; }
  if (state.screen === 'settings') { nav('back-ledger'); return; }
  if (state.screen === 'create') { nav('welcome'); return; }
  if (state.screen === 'join') { nav('welcome'); return; }
  if (state.screen === 'signin') { nav('welcome'); return; }
  if (state.screen === 'live-login') { nav('signin'); return; }
  if (state.screen === 'check') { nav('create'); return; }
  if (state.screen === 'password') { nav('check'); return; }
  if (state.screen === 'add') { nav('ready'); return; }
  if (state.screen === 'pick') { nav('join'); return; }
  if (state.screen === 'invite') { showWelcome(); return; }
  if (state.screen === 'ready') { nav('ledger'); return; }
  if (state.screen === 'ledger' && state.tab !== 'overview') { state.tab = 'overview'; render(); scrollTo(0,0); return; }
  if (state.screen === 'ledger' && state.login) { state.login = false; render(); return; }
  return 'exit';
}

function initRuntimeDeepLinks() {
  const CapApp = window.Capacitor?.Plugins?.App;
  if (CapApp?.addListener) {
    CapApp.addListener('appUrlOpen', e => { if (e?.url) void handleDeepLink(e.url); });
    CapApp.addListener('backButton', () => { if (handleBack() === 'exit') CapApp.exitApp?.(); });
  }
}

// ---------- boot ----------

async function boot() {
  initRuntimeDeepLinks();

  const deep = await launchDeepLink();
  if (deep && await handleDeepLink(deep)) return;

  const d = store.load();
  const c = store.currentContext(d);
  if (c) { await startLocal(c); return; }

  if (!DEMO) {
    try {
      const { data } = (await withTimeout(liveSb.auth.getSession(), 2500)) ?? {};
      if (data?.session) { setLiveLinked(true); await startLive(); return; }
    } catch {}
  }
  if (liveLinked()) { await startLive(); return; }

  if (d.pending?.kind === 'create') { state.screen = 'check'; render(); return; }
  if (d.pending?.kind === 'join') { state.screen = 'pick'; render(); return; }
  if (d.pending?.kind === 'manager') { state.screen = 'invite'; render(); return; }

  showWelcome();
}

boot();
