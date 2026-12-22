import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

test('an amount worth several months is split over the months, dues first, then the next months', { timeout: 120000 }, async t => {
  const app = await startApp();
  t.after(app.stop);
  const root = await app.staff('super_admin');
  await root.ok('PUT', '/settings', { collectionStart: '2026-01', lastCollectionMonth: '2026-03', profitThroughMonth: '2026-03', monthlyAmount: 500 });
  const person = await root.ok('POST', '/members', { name: 'Splitter', phone: '01711000009', status: 'active', joinDate: '2026-01-01' });
  const months = async () => (await app.models.Payment.find({ memberId: person.id, status: { $ne: 'reversed' } }).sort({ month: 1 }).lean()).map(row => [row.month, row.amount]);

  await t.test('one month of money is one deposit for the chosen month', async () => {
    const one = await root.ok('POST', '/payments', { memberId: person.id, month: '2026-01', amount: 500, status: 'verified' });
    assert.equal(one.months, undefined);
    assert.deepEqual(await months(), [['2026-01', 500]]);
  });

  await t.test('three months of money pays the dues, then goes on into the next month', async () => {
    // 2026-02 and 2026-03 are due; the third month is the first one after them.
    const many = await root.ok('POST', '/payments', { memberId: person.id, month: '2026-02', amount: 1500, status: 'verified' });
    assert.deepEqual(many.months, ['2026-02', '2026-03', '2026-04']);
    assert.equal(many.amount, 1500);
    assert.deepEqual(await months(), [['2026-01', 500], ['2026-02', 500], ['2026-03', 500], ['2026-04', 500]]);
    const detail = (await root.get(`/members/${person.id}`));
    assert.deepEqual([detail.dueMonths.length, detail.advanceMonths], [0, ['2026-04']]);
  });

  await t.test('months that already have a deposit are skipped, and a leftover goes on the last month', async () => {
    const more = await root.ok('POST', '/payments', { memberId: person.id, month: '2026-03', amount: 1200, status: 'pending' });
    assert.deepEqual(more.months, ['2026-05', '2026-06']);
    assert.deepEqual((await months()).slice(-2), [['2026-05', 500], ['2026-06', 700]]);
  });

  await t.test('a member with payment history is deleted only after a confirmation, together with that history', async () => {
    const collected = async () => (await root.get('/dashboard')).totalCollection;
    assert.equal(await collected() > 0, true);
    const refused = await root.call('DELETE', `/members/${person.id}`);
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'HAS_HISTORY']);
    const accountant = await app.staff('accountant');
    assert.notEqual((await accountant.call('DELETE', `/members/${person.id}?confirm=true`)).status, 200);
    assert.equal(await app.models.Member.countDocuments({ _id: person.id }), 1);
    await root.ok('DELETE', `/members/${person.id}?confirm=true`);
    assert.equal(await app.models.Member.countDocuments({ _id: person.id }), 0);
    assert.equal(await app.models.Payment.countDocuments({ memberId: person.id }), 0);
    assert.equal(await collected(), 0);
    const kept = await app.models.AuditLog.findOne({ action: 'Deleted', entity: 'members' }).lean();
    assert.equal(kept.before.removed.deposits > 0, true);
  });
});
