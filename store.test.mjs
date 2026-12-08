// Covers the local public flow: one mess per person, invite links, roster-only
// joining, manager invites, and the owner-only rules.
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: k => mem.delete(k),
  clear: () => mem.clear(),
};

const s = await import('./www/store.js');

const reset = () => s.clearAll();
const pw = p => s.hashPassword(p);

// ---------- passwords ----------
{
  const rec = await pw('hunter22');
  assert.ok(rec.salt && rec.hash, 'hash has salt and digest');
  assert.equal(await s.checkPassword('hunter22', rec), true);
  assert.equal(await s.checkPassword('hunter23', rec), false);
  assert.equal(await s.checkPassword('hunter22', { salt: rec.salt, hash: 'nope' }), false);
}

// ---------- create + set password ----------
{
  reset();
  const pending = s.startCreate({ houseName: '  Our House ', yourName: 'Misabah', email: 'Misabah@Example.com ' });
  assert.equal(pending.houseName, 'Our House');
  assert.equal(pending.email, 'misabah@example.com', 'email is normalised');
  assert.equal(pending.code.length, 6);
  assert.equal(pending.joinPassword.length, 6);
  assert.notEqual(pending.code, pending.joinPassword);

  const c = s.completeCreate(await pw('hunter22'));
  assert.equal(c.role, 'owner');
  assert.equal(c.mess.houseName, 'Our House');
  assert.equal(c.mess.managers.length, 1);
  assert.equal(c.mess.managers[0].email, 'misabah@example.com');
  assert.equal(c.mess.ledger.members.length, 1, 'creator is a member');
  assert.equal(c.memberName, 'Misabah');
  assert.equal(s.pendingCreate(), null, 'pending cleared');

  // duplicate email cannot manage a second mess
  s.signOutLocal();
  assert.throws(
    () => s.startCreate({ houseName: 'Second', yourName: 'Misabah', email: 'misabah@example.com' }),
    /already manages Our House/,
  );
}

// ---------- one mess per person, leave/transfer, owner delete ----------
{
  reset();
  const p = s.startCreate({ houseName: 'Our House', yourName: 'Misabah', email: 'misabah@x.com' });
  const c = s.completeCreate(await pw('hunter22'));

  assert.throws(
    () => s.startCreate({ houseName: 'Second', yourName: 'Misabah', email: 'other@x.com' }),
    /already in Our House/,
  );

  // invite a second manager, accept on this device
  const inv = s.inviteManager(c.mess.id, 'Friend@X.com');
  assert.equal(inv.status, 'pending');
  assert.equal(inv.email, 'friend@x.com');
  assert.equal(s.pendingManagerInvite(), null, 'not opened yet');

  s.beginInvite(inv.token);
  const joined = await s.acceptManagerInvite(await pw('friend22'), 'Rafi');
  assert.equal(joined.role, 'manager');
  assert.equal(joined.email, 'friend@x.com');
  assert.equal(joined.mess.managers.filter(m => m.status === 'active').length, 2);
  assert.ok(joined.mess.ledger.members.some(m => m.name === 'Rafi'), 'manager added to roster');

  // owner leaves → oldest remaining manager becomes owner
  const owner = s.setCurrentManager(c.mess.id, 'misabah@x.com');
  assert.equal(owner.role, 'owner');
  s.leaveMess();
  const after = s.load().messes[c.mess.id];
  assert.equal(after.managers.filter(m => m.status === 'active').length, 1);
  assert.equal(after.managers[0].email, 'friend@x.com');
  assert.equal(after.managers[0].role, 'owner');

  // delete is owner-only; the new owner can delete
  assert.throws(() => s.deleteMess(c.mess.id), /No mess is open|Only the owner/);
  s.setCurrentManager(c.mess.id, 'friend@x.com');
  assert.equal(s.deleteMess(c.mess.id), true);
  assert.equal(s.load().messes[c.mess.id], undefined);
}

// ---------- leaving the only manager is blocked ----------
{
  reset();
  const p = s.startCreate({ houseName: 'Solo', yourName: 'Me', email: 'me@x.com' });
  s.completeCreate(await pw('hunter22'));
  assert.throws(() => s.leaveMess(), /only manager/);
}

// ---------- joining: codes, case-insensitivity, roster-only ----------
{
  reset();
  const p = s.startCreate({ houseName: 'Our House', yourName: 'Misabah', email: 'misabah@x.com' });
  const c = s.completeCreate(await pw('hunter22'));
  const codes = { code: c.mess.code, key: c.mess.joinPassword };
  s.signOutLocal();

  assert.throws(() => s.joinMess('ZZZZZZ', codes.key), /couldn't find a mess/);
  assert.throws(() => s.joinMess(codes.code, 'WRONG'), /join password is not right/);

  const mess = s.joinMess(codes.code.toLowerCase(), codes.key.toLowerCase());
  assert.equal(mess.houseName, 'Our House');
  const pj = s.pendingJoin();
  assert.ok(pj, 'join is pending until a name is picked');

  // cannot join a second mess while one is open
  assert.throws(() => s.pickMember('nope'), /Pick your name/);
  const joined = s.pickMember(pj.mess.ledger.members[0].id);
  assert.equal(joined.role, 'member');
  assert.equal(joined.email, null);
  assert.throws(() => s.updateLedger(l => l), /Only a manager/);
  assert.throws(
    () => s.startCreate({ houseName: 'Other', yourName: 'X', email: 'x@x.com' }),
    /already in Our House/,
  );
}

// ---------- member joins only from the manager's roster ----------
{
  reset();
  const p = s.startCreate({ houseName: 'Roster', yourName: 'Boss', email: 'boss@x.com' });
  const c = s.completeCreate(await pw('hunter22'));
  s.updateLedger(l => l, c.mess.id);
  // add people like the Members screen does
  s.updateLedger(l => l.members.push({ id: 'm-rafi', name: 'Rafi', rent_share: 0, active: true, mobile: '' }));
  const codes = { code: c.mess.code, key: c.mess.joinPassword };
  s.signOutLocal();
  s.joinMess(codes.code, codes.key);
  assert.throws(() => s.pickMember('not-on-roster'), /Pick your name/);
  const joined = s.pickMember('m-rafi');
  assert.equal(joined.memberName, 'Rafi');
}

// ---------- manager invite rules ----------
{
  reset();
  const p = s.startCreate({ houseName: 'House', yourName: 'A', email: 'a@x.com' });
  const c = s.completeCreate(await pw('hunter22'));

  assert.throws(() => s.inviteManager(c.mess.id, 'a@x.com'), /already manages House/);
  s.inviteManager(c.mess.id, 'b@x.com');
  assert.throws(() => s.inviteManager(c.mess.id, 'B@x.com'), /already pending/);

  // expired / used invite links are rejected
  const inv = s.inviteManager(c.mess.id, 'd@x.com');
  s.revokeInvite(c.mess.id, inv.token);
  assert.throws(() => s.beginInvite(inv.token), /invalid or has already been used/);
  assert.throws(() => s.beginInvite('nothing'), /invalid/);

  // a member cannot invite
  s.updateLedger(l => l.members.push({ id: 'm1', name: 'M', rent_share: 0, active: true, mobile: '' }));
  const codes = { code: c.mess.code, key: c.mess.joinPassword };
  s.signOutLocal();
  s.joinMess(codes.code, codes.key);
  s.pickMember('m1');
  assert.throws(() => s.inviteManager(c.mess.id, 'z@x.com'), /Only a manager/);
}

// ---------- join password regeneration + rename ----------
{
  reset();
  const p = s.startCreate({ houseName: 'House', yourName: 'A', email: 'a@x.com' });
  const c = s.completeCreate(await pw('hunter22'));
  const old = c.mess.joinPassword;
  const fresh = s.regenerateJoinPassword(c.mess.id);
  assert.notEqual(fresh, old);
  assert.equal(s.load().messes[c.mess.id].joinPassword, fresh);

  s.renameMess(c.mess.id, '  New Name  ');
  assert.equal(s.current().mess.houseName, 'New Name');
  assert.throws(() => s.renameMess(c.mess.id, 'x'), /at least 2/);
}

// ---------- sign in ----------
{
  reset();
  const p = s.startCreate({ houseName: 'House', yourName: 'A', email: 'a@x.com' });
  const c = s.completeCreate(await pw('hunter22'));
  s.signOutLocal();

  assert.throws(() => s.findManagerSignIn('nobody@x.com'), /No manager account/);
  const hit = s.findManagerSignIn('A@X.com');
  assert.equal(await s.checkPassword('hunter22', hit.record), true);
  const back = s.setCurrentManager(hit.mess.id, 'a@x.com');
  assert.equal(back.role, 'owner');
  assert.equal(s.current().mess.houseName, 'House');
}

// ---------- sample data ----------
{
  reset();
  const p = s.startCreate({ houseName: 'House', yourName: 'A', email: 'a@x.com' });
  const c = s.completeCreate(await pw('hunter22'));
  s.seedSample(c.mess.id);
  const l = s.current().mess.ledger;
  assert.ok(l.members.length >= 4, 'sample people added');
  assert.ok(l.meals.length > 20, 'sample meals added');
  assert.ok(l.expenses.some(e => e.category === 'food'), 'bazar expenses');
  assert.ok(l.expenses.some(e => e.category === 'rent'), 'rent expense');
  assert.ok(l.deposits.length >= 3, 'deposits added');
  assert.throws(() => s.seedSample(c.mess.id), /already has entries/);
}

console.log('ok');
