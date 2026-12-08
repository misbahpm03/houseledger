// Supabase-backed client scoped to one mess. Same shape as local.js.
const DEFAULTS = {
  members: { rent_share: 0, active: true, mobile: '' },
  meals: { count: 0 },
  expenses: { category: 'food', amount: 0, note: null, paid_by: null },
  deposits: { amount: 0 },
};

class Query {
  constructor(sb, table, messId) {
    this.sb = sb; this.t = table; this.messId = messId;
    this.op = 'select'; this.filters = []; this._order = null; this.row = null;
    this.onConflict = null;
  }
  select() { return this; }
  gte(k, v) { this.filters.push([k, 'gte', v]); return this; }
  lt(k, v) { this.filters.push([k, 'lt', v]); return this; }
  eq(k, v) { this.filters.push([k, 'eq', v]); return this; }
  order(k, { ascending = true } = {}) { this._order = { k, ascending }; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(patch) { this.op = 'update'; this.row = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  upsert(row, { onConflict } = {}) { this.op = 'upsert'; this.row = row; this.onConflict = onConflict; return this; }

  then(resolve, reject) { return this.run().then(resolve, reject); }

  apply(q) {
    let r = q;
    for (const [k, op, v] of this.filters) r = r[op](k, v);
    if (this.messId) r = r.eq('mess_id', this.messId);
    if (this._order) r = r.order(this._order.k, { ascending: this._order.ascending });
    return r;
  }

  async run() {
    if (this.op === 'select') return await this.apply(this.sb.from(this.t).select('*'));
    if (this.op === 'insert') {
      const row = { ...DEFAULTS[this.t], ...this.row, mess_id: this.messId };
      return await this.sb.from(this.t).insert(row);
    }
    if (this.op === 'update') return await this.apply(this.sb.from(this.t).update(this.row));
    if (this.op === 'delete') return await this.apply(this.sb.from(this.t).delete());
    if (this.op === 'upsert') {
      const rows = [this.row].flat().map(r => ({ ...DEFAULTS[this.t], ...r, mess_id: this.messId }));
      return await this.sb.from(this.t).upsert(rows, { onConflict: this.onConflict });
    }
    return { data: null, error: { message: 'Unknown op' } };
  }
}

export function remoteClient(sb, messId) {
  return {
    messId,
    from: table => new Query(sb, table, messId),
    rpc: (name, args) => sb.rpc(name, args),
    auth: sb.auth,
  };
}
