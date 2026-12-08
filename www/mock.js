// Fake Supabase client for building the UI without a backend.
// Covers only the calls app.js makes; data lives in localStorage.
// Demo manager login: manager@demo (any password)
const KEY = 'house-ledger-demo-v2';

export function seed() {
  const ids = ['m1', 'm2', 'm3', 'm4', 'm5'];
  const members = [
    { id: 'm1', name: 'Misabah', rent_share: 6000, active: true },
    { id: 'm2', name: 'Rafi', rent_share: 5000, active: true },
    { id: 'm3', name: 'Tanvir', rent_share: 5000, active: true },
    { id: 'm4', name: 'Sakib', rent_share: 4000, active: true },
    { id: 'm5', name: 'Nayeem', rent_share: 4000, active: true },
  ];
  const now = new Date();
  const day = d => new Date(now.getFullYear(), now.getMonth(), Math.min(d, now.getDate())).toLocaleDateString('en-CA');
  const meals = [];
  for (let d = 1; d <= now.getDate(); d++)
    ids.forEach((id, i) => meals.push({ id: `meal-${d}-${id}`, member_id: id, date: day(d), count: [2, 3, 2, 1, 3, 2, 0][(d * 3 + i * 5) % 7] }));
  let n = 0;
  const ex = (paid_by, category, amount, note, d) => ({ id: `e${n++}`, paid_by, category, amount, note, date: day(d) });
  const expenses = [
    ex('m1', 'rent', 24000, 'House rent', 1),
    ex(null, 'food', 3200, 'Rice 25kg, oil, onions', 1),
    ex('m2', 'food', 1450, 'Fish and vegetables', 3),
    ex(null, 'food', 2100, 'Chicken, eggs, spices', 6),
    ex('m3', 'utility', 1800, 'Electricity bill', 8),
    ex(null, 'utility', 1000, 'Internet', 10),
    ex(null, 'other', 400, 'Cleaning supplies', 12),
    ex('m4', 'food', 1850, 'Beef, potatoes, lentils', 15),
    ex(null, 'utility', 1100, 'Gas bill', 18),
    ex(null, 'food', 2650, 'Weekly bazar', 22),
    ex('m5', 'food', 980, 'Milk, bread, fruit', 26),
    ex(null, 'other', 1500, 'Cook salary', 28),
  ];
  const deposits = ids.map((id, i) => ({ id: `d${i}`, member_id: id, amount: 3000 + i * 500, date: day(1) }))
    .concat([{ id: 'd9', member_id: 'm2', amount: 2000, date: day(15) }]);
  return { managers: [{ email: 'manager@demo' }], members, meals, expenses, deposits };
}

const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let db = load(KEY) || seed();
const DEFAULTS = { members: { rent_share: 0, active: true } };

class Query {
  constructor(table) { this.t = table; this.filters = []; this.op = 'select'; }
  select() { return this; }
  gte(k, v) { this.filters.push(r => r[k] >= v); return this; }
  lt(k, v) { this.filters.push(r => r[k] < v); return this; }
  eq(k, v) { this.filters.push(r => r[k] === v); return this; }
  order(k, { ascending = true } = {}) { this.sort = { k, dir: ascending ? 1 : -1 }; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(patch) { this.op = 'update'; this.row = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  upsert(row, { onConflict }) { this.op = 'upsert'; this.row = row; this.keys = onConflict.split(','); return this; }
  then(resolve, reject) { return Promise.resolve().then(() => this.run()).then(resolve, reject); }

  run() {
    const match = r => this.filters.every(f => f(r));
    const rows = db[this.t];
    if (this.op === 'select') {
      const out = rows.filter(match);
      if (this.sort) { const { k, dir } = this.sort; out.sort((a, b) => dir * ((a[k] > b[k]) - (a[k] < b[k]))); }
      return { data: structuredClone(out), error: null };
    }
    if (!session) return { data: null, error: { message: 'Only the manager can make changes.' } };
    if (this.op === 'insert') rows.push({ id: crypto.randomUUID(), ...DEFAULTS[this.t], ...this.row });
    if (this.op === 'update') rows.filter(match).forEach(r => Object.assign(r, this.row));
    if (this.op === 'delete') db[this.t] = rows.filter(r => !match(r));
    if (this.op === 'upsert') [this.row].flat().forEach(row => {
      const hit = rows.find(r => this.keys.every(k => r[k] === row[k]));
      hit ? Object.assign(hit, row) : rows.push({ id: crypto.randomUUID(), ...row });
    });
    store(KEY, db);
    return { data: null, error: null };
  }
}

let session = load(KEY + '-session');
const listeners = [];
const setSession = s => { session = s; store(KEY + '-session', s); listeners.forEach(cb => cb(s ? 'SIGNED_IN' : 'SIGNED_OUT', s)); };

export function mockClient() {
  return {
    from: t => new Query(t),
    auth: {
      onAuthStateChange(cb) { listeners.push(cb); cb('INITIAL_SESSION', session); },
      async signInWithPassword({ email }) { setSession({ user: { id: email, email } }); return { error: null }; },
      async signOut() { setSession(null); return { error: null }; },
    },
  };
}
