// Local-first data store for the public create/join flow.
// This is the stand-in for the multi-mess backend: one mess per person,
// invite links instead of passwords in email, read-only members.
// Everything lives in localStorage until the Supabase schema is built.

const KEY = 'house-ledger-public-v1';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no O/0/I/1
export const INVITE_TTL = 24 * 60 * 60 * 1000;

let memory = null; // fallback when localStorage is blocked
const readRaw = () => { try { return localStorage.getItem(KEY); } catch { return memory; } };
const writeRaw = v => { try { localStorage.setItem(KEY, v); } catch { memory = v; } };

const iso = d => d.toLocaleDateString('en-CA');
const now = () => Date.now();

export function randomId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

export function makeToken() { return randomId().replace(/-/g, ''); }

export function makeCode(len = 6, alphabet = CODE_ALPHABET) {
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  return [...buf].map(b => alphabet[b % alphabet.length]).join('');
}

export function makeCodes() { return { code: makeCode(6), joinPassword: makeCode(6) }; }

export const normCode = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const normEmail = s => String(s ?? '').trim().toLowerCase();

const b64 = bytes => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};

export async function hashPassword(password, salt) {
  salt = salt || b64(crypto.getRandomValues(new Uint8Array(16)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${password}`));
  return { salt, hash: b64(new Uint8Array(digest)) };
}

export async function checkPassword(password, record) {
  if (!record?.salt || !record?.hash) return false;
  const { hash } = await hashPassword(password, record.salt);
  return hash === record.hash;
}

export function emptyStore() {
  return { v: 1, messes: {}, current: null, pending: null, passwords: {}, createdAt: now() };
}

function normalize(raw) {
  const d = emptyStore();
  if (!raw || typeof raw !== 'object') return d;
  return {
    ...d,
    ...raw,
    v: 1,
    messes: raw.messes && typeof raw.messes === 'object' ? raw.messes : {},
    passwords: raw.passwords && typeof raw.passwords === 'object' ? raw.passwords : {},
  };
}

export function load() {
  try {
    const raw = JSON.parse(readRaw());
    if (raw && raw.v === 1) return normalize(raw);
  } catch { /* start clean */ }
  return emptyStore();
}

export function save(d) { writeRaw(JSON.stringify(d)); }
export function update(fn) { const d = load(); const out = fn(d); save(d); return out; }
export function clearAll() { writeRaw(''); memory = null; }

export function currentContext(d = load()) {
  if (!d.current) return null;
  const mess = d.messes[d.current.messId];
  if (!mess) return null;
  return { ...d.current, mess };
}

export function current() { return currentContext(); }

export function updateLedger(fn) {
  return update(d => {
    const c = currentContext(d);
    if (!c) throw new Error('No mess is open.');
    if (c.role === 'member') throw new Error('Only a manager can make changes.');
    return fn(c.mess.ledger, c.mess);
  });
}

export function ledger() { return current()?.mess?.ledger ?? null; }

// ---------- remote session helpers (backend-backed public flow) ----------
export function saveRemoteSession({ mess, role, email, memberId, memberName }) {
  return update(d => {
    d.messes[mess.id] = {
      id: mess.id, code: mess.code, joinPassword: mess.joinPassword || '',
      houseName: mess.name || mess.houseName, ownerEmail: mess.owner_email || mess.ownerEmail || '',
      remote: true,
      managers: mess.managers || [],
      ledger: { members: [], meals: [], expenses: [], deposits: [] },
      createdAt: mess.created_at || now(),
    };
    d.current = { messId: mess.id, role, email: email || null, memberId: memberId || null, memberName: memberName || null };
    d.pending = null;
    return currentContext(d);
  });
}

export function setPendingRemote(pending) { return update(d => { d.pending = pending; return d.pending; }); }
export function remoteMess(messId) { const d = load(); const m = d.messes[messId]; return m?.remote ? m : null; }

export function messById(d, id) { return d.messes[id] ?? null; }

export function findMessByCode(d, code) {
  const want = normCode(code);
  if (!want) return null;
  return Object.values(d.messes).find(m => normCode(m.code) === want) ?? null;
}

export function findActiveManagerByEmail(d, email) {
  const want = normEmail(email);
  for (const mess of Object.values(d.messes)) {
    const manager = (mess.managers ?? []).find(m => m.status === 'active' && normEmail(m.email) === want);
    if (manager) return { mess, manager };
  }
  return null;
}

export function isManagerOf(mess, email) {
  const want = normEmail(email);
  return (mess?.managers ?? []).some(m => m.status === 'active' && normEmail(m.email) === want);
}

// ---------- create ----------

export function startCreate({ houseName, yourName, email }) {
  const d = load();
  email = normEmail(email);
  if (d.current) {
    const c = currentContext(d);
    throw new Error(`You're already in ${c.mess.houseName}. Leave it before creating another mess.`);
  }
  const existing = findActiveManagerByEmail(d, email);
  if (existing) throw new Error(`That email already manages ${existing.mess.houseName}. Sign in instead, or use another email.`);

  const { code, joinPassword } = makeCodes();
  d.pending = {
    kind: 'create', houseName: houseName.trim(), yourName: yourName.trim(), email,
    code, joinPassword, token: makeToken(), createdAt: now(), expiresAt: now() + INVITE_TTL,
  };
  save(d);
  return d.pending;
}

export function resendCreateInvite() {
  return update(d => {
    if (d.pending?.kind !== 'create') throw new Error('No invite is waiting.');
    d.pending.token = makeToken();
    d.pending.createdAt = now();
    d.pending.expiresAt = now() + INVITE_TTL;
    return d.pending;
  });
}

export function pendingCreate() {
  const p = load().pending;
  return p?.kind === 'create' ? p : null;
}

export function createInviteLink(token, base = 'https://links.houseledger.app') {
  return `${base}/invite/${token}`;
}

export function completeCreate(passwordRecord) {
  return update(d => {
    const p = d.pending;
    if (p?.kind !== 'create') throw new Error('This invite is no longer valid.');
    if (p.expiresAt && now() > p.expiresAt) throw new Error('This invite has expired. Ask for a new one.');
    const existing = findActiveManagerByEmail(d, p.email);
    if (existing) throw new Error(`That email already manages ${existing.mess.houseName}. Sign in instead.`);

    const id = randomId();
    const member = { id: randomId(), name: p.yourName, rent_share: 0, active: true, mobile: '' };
    const mess = {
      id,
      code: p.code,
      joinPassword: p.joinPassword,
      houseName: p.houseName,
      ownerEmail: p.email,
      managers: [{ email: p.email, name: p.yourName, role: 'owner', status: 'active', joinedAt: now() }],
      ledger: { members: [member], meals: [], expenses: [], deposits: [] },
      createdAt: now(),
    };
    d.messes[id] = mess;
    d.passwords[p.email] = passwordRecord;
    d.current = { messId: id, role: 'owner', email: p.email, memberId: member.id, memberName: member.name };
    d.pending = null;
    return currentContext(d);
  });
}

// ---------- join ----------

const attempts = { count: 0, first: 0, blockedUntil: 0 };
function guardAttempts() {
  const t = now();
  if (attempts.blockedUntil > t) throw new Error(`Too many tries. Wait ${Math.ceil((attempts.blockedUntil - t) / 1000)}s and try again.`);
}
function noteFailure() {
  const t = now();
  if (!attempts.first || t - attempts.first > 60_000) { attempts.count = 0; attempts.first = t; }
  attempts.count += 1;
  if (attempts.count >= 5) { attempts.blockedUntil = t + 30_000; attempts.count = 0; attempts.first = 0; }
}
function noteSuccess() { attempts.count = 0; attempts.first = 0; attempts.blockedUntil = 0; }

export function joinMess(code, key) {
  guardAttempts();
  const d = load();
  const mess = findMessByCode(d, code);
  if (!mess) { noteFailure(); throw new Error("We couldn't find a mess with that Mess ID."); }
  if (normCode(mess.joinPassword) !== normCode(key)) {
    noteFailure();
    throw new Error('That join password is not right. Ask your manager.');
  }
  if (d.current && d.current.messId !== mess.id) {
    const c = currentContext(d);
    throw new Error(`You're already in ${c.mess.houseName}. Leave that mess first.`);
  }
  if (d.current?.messId === mess.id) throw new Error(`You're already in ${mess.houseName}.`);

  noteSuccess();
  d.pending = { kind: 'join', messId: mess.id, createdAt: now() };
  save(d);
  return mess;
}

export function pendingJoin() {
  const d = load();
  const p = d.pending;
  if (p?.kind !== 'join') return null;
  if (p.remote && p.mess) return { pending: p, mess: p.mess };
  const mess = d.messes[p.messId];
  return mess ? { pending: p, mess } : null;
}

export function pickMember(memberId) {
  return update(d => {
    const p = d.pending;
    if (p?.kind !== 'join') throw new Error('Join the mess again.');
    const mess = p.remote ? p.mess : d.messes[p.messId];
    if (!mess) throw new Error('This mess no longer exists.');
    const list = p.remote ? (mess.members || []) : mess.ledger.members;
    const member = list.find(m => m.id === memberId);
    if (!member) throw new Error('Pick your name from the list.');
    if (p.remote) {
      d.messes[mess.id] = { id: mess.id, code: mess.code, joinPassword: '', houseName: mess.name || mess.houseName, ownerEmail: '', remote: true, managers: [], ledger: { members: [], meals: [], expenses: [], deposits: [] }, createdAt: now() };
    }
    d.current = { messId: mess.id, role: 'member', memberId: member.id, memberName: member.name, email: null };
    d.pending = null;
    return currentContext(d);
  });
}

// ---------- managers ----------

export function inviteManager(messId, email, invitedBy = '') {
  return update(d => {
    const mess = d.messes[messId];
    if (!mess) throw new Error('This mess no longer exists.');
    const c = currentContext(d);
    if (!c || c.messId !== messId || c.role === 'member') throw new Error('Only a manager can invite another manager.');
    email = normEmail(email);

    const existing = findActiveManagerByEmail(d, email);
    if (existing) throw new Error(`That email already manages ${existing.mess.houseName}.`);
    if ((mess.managers ?? []).some(m => m.status === 'pending' && normEmail(m.email) === email)) {
      throw new Error('An invite is already pending for that email.');
    }

    const invite = {
      email, name: '', role: 'manager', status: 'pending', token: makeToken(),
      invitedBy, invitedAt: now(), expiresAt: now() + INVITE_TTL,
    };
    mess.managers.push(invite);
    return invite;
  });
}

export function revokeInvite(messId, token) {
  return update(d => {
    const mess = d.messes[messId];
    if (!mess) throw new Error('This mess no longer exists.');
    const c = currentContext(d);
    if (!c || c.messId !== messId || c.role === 'member') throw new Error('Only a manager can do that.');
    mess.managers = mess.managers.filter(m => m.token !== token || m.status !== 'pending');
    return true;
  });
}

export function findInviteByToken(token) {
  const d = load();
  const t = String(token ?? '');
  if (!t) throw new Error('This invite link is invalid.');

  if (d.pending?.kind === 'create' && d.pending.token === t) {
    if (d.pending.expiresAt && now() > d.pending.expiresAt) throw new Error('This invite has expired. Ask for a new one.');
    return { kind: 'create', pending: d.pending };
  }

  for (const mess of Object.values(d.messes)) {
    const invite = (mess.managers ?? []).find(m => m.status === 'pending' && m.token === t);
    if (invite) {
      if (invite.expiresAt && now() > invite.expiresAt) throw new Error('This invite has expired. Ask for a new one.');
      return { kind: 'manager', mess, invite };
    }
  }
  throw new Error('This invite link is invalid or has already been used.');
}

export function beginInvite(token) {
  const found = findInviteByToken(token);
  if (found.kind === 'create') return { kind: 'create', pending: found.pending };

  if (loadedCurrentOtherThan(found.mess.id)) {
    const c = currentContext();
    throw new Error(`You're already in ${c.mess.houseName}. Leave it before joining another mess.`);
  }

  update(d => {
    d.pending = {
      kind: 'manager', messId: found.mess.id, email: normEmail(found.invite.email),
      token, createdAt: now(),
    };
  });
  return { kind: 'manager', mess: found.mess, invite: found.invite };
}

export function pendingManagerInvite() {
  const d = load();
  const p = d.pending;
  if (p?.kind !== 'manager') return null;
  if (p.remote) return { pending: p, mess: p.mess || { id: p.messId, name: p.houseName, houseName: p.houseName, code: '' }, invite: p.invite || { email: p.email, token: p.token, name: '' } };
  const mess = d.messes[p.messId];
  if (!mess) return null;
  const invite = (mess.managers ?? []).find(m => m.status === 'pending' && m.token === p.token);
  if (!invite) return null;
  return { pending: p, mess, invite };
}

const loadedCurrentOtherThan = (messId) => {
  const d = load();
  return d.current && d.current.messId !== messId;
};

export async function acceptManagerInvite(passwordRecord, yourName) {
  const d = load();
  const p = d.pending;
  if (p?.kind !== 'manager') throw new Error('This invite is no longer valid.');
  const mess = d.messes[p.messId];
  if (!mess) throw new Error('This mess no longer exists.');
  const invite = (mess.managers ?? []).find(m => m.status === 'pending' && m.token === p.token);
  if (!invite) throw new Error('This invite has already been used. Ask for a new one.');
  if (invite.expiresAt && now() > invite.expiresAt) throw new Error('This invite has expired. Ask for a new one.');
  if (d.current && d.current.messId !== mess.id) {
    throw new Error(`You're already in ${currentContext(d).mess.houseName}. Leave it before joining another mess.`);
  }
  const other = findActiveManagerByEmail(d, invite.email);
  if (other && other.mess.id !== mess.id) throw new Error(`That email already manages ${other.mess.houseName}.`);

  const name = String(yourName ?? '').trim();
  if (!name) throw new Error('Enter your name.');

  mess.managers = mess.managers.map(m => m.token === p.token && m.status === 'pending'
    ? { ...m, name, role: 'manager', status: 'active', joinedAt: now(), token: undefined }
    : m);

  let member = mess.ledger.members.find(m => m.name.trim().toLowerCase() === name.toLowerCase());
  if (!member) {
    member = { id: randomId(), name, rent_share: 0, active: true, mobile: '' };
    mess.ledger.members.push(member);
  }
  d.passwords[invite.email] = passwordRecord;
  d.current = { messId: mess.id, role: 'manager', email: invite.email, memberId: member.id, memberName: member.name };
  d.pending = null;
  save(d);
  return currentContext(d);
}

export function findManagerSignIn(email) {
  const d = load();
  const hit = findActiveManagerByEmail(d, email);
  if (!hit) throw new Error('No manager account uses that email.');
  const record = d.passwords[normEmail(email)];
  if (!record) throw new Error('No password is set for that email yet.');
  return { ...hit, record };
}

export function setCurrentManager(messId, email) {
  return update(d => {
    const mess = d.messes[messId];
    if (!mess) throw new Error('This mess no longer exists.');
    const manager = (mess.managers ?? []).find(m => m.status === 'active' && normEmail(m.email) === normEmail(email));
    if (!manager) throw new Error('That account is not a manager here.');
    let member = mess.ledger.members.find(m => m.name.trim().toLowerCase() === manager.name.trim().toLowerCase());
    if (!member) {
      member = { id: randomId(), name: manager.name || manager.email.split('@')[0], rent_share: 0, active: true, mobile: '' };
      mess.ledger.members.push(member);
      manager.name ||= member.name;
    }
    d.current = { messId: mess.id, role: manager.role === 'owner' ? 'owner' : 'manager', email: normEmail(email), memberId: member.id, memberName: member.name };
    d.pending = null;
    return currentContext(d);
  });
}

export function changePassword(email, passwordRecord) {
  return update(d => {
    d.passwords[normEmail(email)] = passwordRecord;
    return true;
  });
}

// ---------- mess management ----------

export function renameMess(messId, houseName) {
  return update(d => {
    const mess = requireManager(d, messId);
    const name = String(houseName ?? '').trim();
    if (name.length < 2) throw new Error('Give the house a name with at least 2 characters.');
    mess.houseName = name;
    return mess;
  });
}

export function regenerateJoinPassword(messId) {
  return update(d => {
    const mess = requireManager(d, messId);
    mess.joinPassword = makeCode(6);
    return mess.joinPassword;
  });
}

export function leaveMess() {
  return update(d => {
    const c = currentContext(d);
    if (!c) throw new Error('No mess is open.');
    const { mess } = c;
    const email = normEmail(c.email);

    if (c.role !== 'member') {
      const others = (mess.managers ?? []).filter(m => m.status === 'active' && normEmail(m.email) !== email);
      if (c.role === 'owner' && !others.length) {
        throw new Error("You're the only manager. Invite another manager first, or delete the mess.");
      }
      mess.managers = (mess.managers ?? []).filter(m => !(m.status === 'active' && normEmail(m.email) === email));
      if (c.role === 'owner' && others.length) {
        others.sort((a, b) => (a.joinedAt ?? 0) - (b.joinedAt ?? 0));
        others[0].role = 'owner';
      }
    }
    d.current = null;
    d.pending = null;
    return true;
  });
}

export function deleteMess(messId) {
  return update(d => {
    const c = currentContext(d);
    if (!c || c.messId !== messId || c.role !== 'owner') throw new Error('Only the owner can delete this mess.');
    delete d.messes[messId];
    d.current = null;
    d.pending = null;
    return true;
  });
}

function requireManager(d, messId) {
  const c = currentContext(d);
  if (!c || c.messId !== messId || c.role === 'member') throw new Error('Only a manager can do that.');
  return c.mess;
}

export function signOutLocal() {
  return update(d => { d.current = null; d.pending = null; return true; });
}

export function clearPending() {
  return update(d => { d.pending = null; return true; });
}

export function setPending(reset) {
  return update(d => { d.pending = reset; return true; });
}

// ---------- sample data (local preview) ----------

const SAMPLE_PEOPLE = [
  { name: 'Nayeem', mobile: '01822-000000', rent_share: 6000, active: true },
  { name: 'Rafi', mobile: '01933-000000', rent_share: 6000, active: true },
  { name: 'Sakib', mobile: '01644-000000', rent_share: 6000, active: true },
  { name: 'Guest', mobile: '', rent_share: 0, active: false },
];

export function hasSample(mess) {
  const l = mess?.ledger;
  return !!(l && (l.meals.length || l.expenses.length || l.deposits.length));
}

export function seedSample(messId) {
  return update(d => {
    const mess = requireManager(d, messId);
    if (hasSample(mess)) throw new Error('This mess already has entries, so sample data was not added.');
    const l = mess.ledger;
    const me = l.members[0];
    if (!me) throw new Error('Add yourself as a member first.');

    for (const p of SAMPLE_PEOPLE) {
      if (!l.members.some(m => m.name.toLowerCase() === p.name.toLowerCase())) {
        l.members.push({ id: randomId(), ...p });
      }
    }

    // Make the sample rent add up: the house rent expense is split across the
    // bill payers, so fill in any shares that are still unset.
    const payers = l.members.filter(m => m.active);
    const rentTotal = 24000;
    const fixed = payers.reduce((s, m) => s + (Number(m.rent_share) || 0), 0);
    const unset = payers.filter(m => !Number(m.rent_share));
    if (unset.length && fixed < rentTotal) {
      const each = Math.round((rentTotal - fixed) / unset.length);
      unset.forEach(m => (m.rent_share = each));
    }

    const today = new Date();
    // A complete month reads better than a half-finished current one.
    const base = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const month = iso(base).slice(0, 7);
    const last = new Date(today.getFullYear(), today.getMonth(), 0).getDate();
    const day = n => `${month}-${String(n).padStart(2, '0')}`;
    const rhythm = [2, 3, 2, 1, 3, 2, 0];

    l.members.forEach((m, i) => {
      for (let n = 1; n <= last; n++) {
        const count = rhythm[(n * 3 + i * 5) % 7];
        if (count) l.meals.push({ id: randomId(), member_id: m.id, date: day(n), count });
      }
    });

    const who = name => l.members.find(m => m.name.toLowerCase() === name.toLowerCase())?.id ?? null;
    const spend = (paid_by, category, amount, note, n) =>
      l.expenses.push({ id: randomId(), paid_by, category, amount, note, date: day(n) });
    spend(me.id, 'rent', 24000, 'House rent', 1);
    spend(null, 'food', 3200, 'Rice 25kg, oil, onions', 1);
    spend(who('Rafi'), 'food', 1450, 'Fish and vegetables', 3);
    spend(null, 'food', 2100, 'Chicken, eggs, spices', Math.min(6, last));
    spend(who('Sakib'), 'utility', 1800, 'Electricity bill', Math.min(8, last));
    spend(null, 'utility', 1000, 'Internet', Math.min(10, last));
    spend(null, 'other', 400, 'Cleaning supplies', Math.min(12, last));
    spend(who('Nayeem'), 'food', 1850, 'Beef, potatoes, lentils', Math.min(15, last));
    spend(null, 'utility', 1100, 'Gas bill', Math.min(18, last));
    spend(null, 'food', 2650, 'Weekly bazar', Math.min(22, last));
    spend(who('Guest'), 'food', 980, 'Milk, bread, fruit', Math.min(26, last));
    spend(null, 'other', 1500, 'Cook salary', Math.min(28, last));

    l.members.forEach((m, i) => {
      if (m.active) l.deposits.push({ id: randomId(), member_id: m.id, amount: 3000 + i * 500, date: day(1) });
    });
    if (who('Rafi')) l.deposits.push({ id: randomId(), member_id: who('Rafi'), amount: 2000, date: day(Math.min(15, last)) });

    return { mess, month };
  });
}
