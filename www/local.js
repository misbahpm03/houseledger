// A Supabase-shaped client over the local public store, so the existing
// ledger views work unchanged before the real multi-mess backend exists.
import * as store from './store.js';

const DEFAULTS = {
  members: { rent_share: 0, active: true, mobile: '' },
  meals: { count: 0 },
  expenses: { category: 'food', amount: 0, note: null, paid_by: null },
  deposits: { amount: 0 },
};

class Query {
  constructor(table) {
    this.t = table;
    this.filters = [];
    this.op = 'select';
    this.sort = null;
  }

  select() { return this; }
  gte(k, v) { this.filters.push(r => r[k] >= v); return this; }
  lt(k, v) { this.filters.push(r => r[k] < v); return this; }
  eq(k, v) { this.filters.push(r => r[k] === v); return this; }
  order(k, { ascending = true } = {}) { this.sort = { k, dir: ascending ? 1 : -1 }; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(patch) { this.op = 'update'; this.row = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  upsert(row, { onConflict }) { this.op = 'upsert'; this.row = row; this.keys = (onConflict ?? 'id').split(','); return this; }

  then(resolve, reject) { return Promise.resolve().then(() => this.run()).then(resolve, reject); }

  run() {
    const c = store.current();
    if (!c) return { data: [], error: { message: 'No mess is open.' } };
    const rows = c.mess.ledger[this.t];
    if (!Array.isArray(rows)) return { data: [], error: { message: `Unknown table: ${this.t}` } };

    const match = r => this.filters.every(f => f(r));
    if (this.op === 'select') {
      const out = rows.filter(match);
      if (this.sort) {
        const { k, dir } = this.sort;
        out.sort((a, b) => dir * ((a[k] > b[k]) - (a[k] < b[k])));
      }
      return { data: structuredClone(out), error: null };
    }

    if (c.role === 'member') return { data: null, error: { message: 'Only a manager can make changes.' } };

    try {
      store.updateLedger(ledger => {
        const target = ledger[this.t];
        if (this.op === 'insert') target.push({ id: store.randomId(), ...DEFAULTS[this.t], ...this.row });
        if (this.op === 'update') target.filter(match).forEach(r => Object.assign(r, this.row));
        if (this.op === 'delete') ledger[this.t] = target.filter(r => !match(r));
        if (this.op === 'upsert') [this.row].flat().forEach(row => {
          const hit = target.find(r => this.keys.every(k => r[k] === row[k]));
          if (hit) Object.assign(hit, row);
          else target.push({ id: store.randomId(), ...DEFAULTS[this.t], ...row });
        });
      });
      return { data: null, error: null };
    } catch (e) {
      return { data: null, error: { message: e?.message ?? String(e) } };
    }
  }
}

export function localClient() {
  return {
    from: table => new Query(table),
    auth: {
      onAuthStateChange(cb) {
        const c = store.current();
        cb(c ? 'INITIAL_SESSION' : 'SIGNED_OUT', c
          ? { user: { id: c.email ?? c.memberId, email: c.email ?? null } }
          : null);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() {
        const c = store.current();
        return { data: { session: c?.email ? { user: { id: c.email, email: c.email } } : null }, error: null };
      },
      async signOut() { store.signOutLocal(); return { error: null }; },
      async signInWithPassword() { return { error: { message: 'Use the manager sign-in screen.' } }; },
    },
  };
}
