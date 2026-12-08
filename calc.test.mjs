import assert from 'node:assert/strict';
import { settle } from './www/calc.js';

const members = [
  { id: 'a', name: 'A', rent_share: 5000, active: true },
  { id: 'b', name: 'B', rent_share: 4000, active: true },
  { id: 'c', name: 'C', rent_share: 3000, active: true },
];
const meals = [
  { member_id: 'a', count: 30 }, { member_id: 'b', count: 20 }, { member_id: 'c', count: 10 },
];
const expenses = [
  { paid_by: 'a', category: 'food', amount: 4000 },
  { paid_by: null, category: 'food', amount: 2000 }, // from house fund
  { paid_by: 'a', category: 'rent', amount: 12000 },
  { paid_by: 'c', category: 'utility', amount: 1500 },
];
const deposits = [{ member_id: 'b', amount: 3000 }];

const r = settle(members, meals, expenses, deposits);
assert.equal(r.mealRate, 100); // 6000 / 60
const [a, b, c] = r.rows;
assert.equal(a.cost, 3000 + 5000 + 500);
assert.equal(a.balance, 16000 - 8500);
assert.equal(b.balance, 3000 - (2000 + 4000 + 500));
assert.equal(c.balance, 1500 - (1000 + 3000 + 500));
assert.deepEqual([a.deposited, a.bought, b.deposited, b.bought], [0, 16000, 3000, 0]);
// balances sum to cash left in the fund: deposits − fund spending
assert.equal(r.rows.reduce((s, x) => s + x.balance, 0), 3000 - 2000);
assert.equal(r.fund, 1000);
assert.deepEqual(settle([], [], [], []).rows, []);

// guests (active = false) still pay for meals but never share rent or bills
const g = settle(
  [{ id: 'g', name: 'G', rent_share: 5000, active: false }, { id: 'a', name: 'A', rent_share: 5000, active: true }],
  [{ member_id: 'g', count: 5 }, { member_id: 'a', count: 5 }],
  [{ paid_by: null, category: 'food', amount: 1000 }, { paid_by: null, category: 'utility', amount: 400 }],
  []);
assert.equal(g.mealRate, 100);
assert.equal(g.rows[0].foodCost, 500);
assert.equal(g.rows[0].rent, 0);
assert.equal(g.rows[0].shared, 0);
assert.equal(g.rows[1].shared, 400);
console.log('ok');
