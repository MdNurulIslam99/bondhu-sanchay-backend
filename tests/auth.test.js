import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PASSWORD, startApp } from './helpers.js';

test('authentication, permissions, member privacy and password reset', { timeout: 180000 }, async t => {
  const app = await startApp();
  t.after(app.stop);
  const { outbox } = await import('../src/lib/notify.js');
  const root = await app.staff('super_admin');
  const post = (path, body, options) => app.request(path, { method: 'POST', body, ...options });

  await t.test('five wrong passwords lock the account, even for the right password', async () => {
    await app.models.User.create({ name: 'Lock', email: 'lock@example.test', role: 'viewer', status: 'active', passwordHash: (await app.models.User.findOne({ email: 'super_admin@example.test' }).select('+passwordHash')).passwordHash });
    for (let n = 0; n < 5; n++) {
      const result = await post('/auth/login', { email: 'lock@example.test', password: 'wrong' });
      assert.equal(result.status, 401);
      assert.equal(result.body.message, 'Incorrect email or password.');
    }
    const locked = await post('/auth/login', { email: 'lock@example.test', password: PASSWORD });
    assert.equal(locked.status, 429);
    assert.match(locked.body.message, /Try again in 5 minutes/);
    await app.models.LoginAttempt.deleteMany({});
  });

  await t.test('unknown and inactive accounts get the same generic answer', async () => {
    await app.models.User.create({ name: 'Off', email: 'off@example.test', role: 'viewer', status: 'inactive' });
    for (const email of ['nobody@example.test', 'off@example.test']) {
      assert.equal((await post('/auth/login', { email, password: PASSWORD })).body.message, 'Incorrect email or password.');
    }
    await app.models.LoginAttempt.deleteMany({});
  });

  await t.test('cookie sessions need an allowed origin for writes; bearer does not', async () => {
    const login = await post('/auth/login', { email: 'super_admin@example.test', password: PASSWORD }, { headers: { origin: 'http://localhost:3000' } });
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    assert.match(login.headers.getSetCookie()[0], /HttpOnly/);
    assert.equal((await app.request('/auth/me', { headers: { cookie } })).status, 200);
    const faq = { question: 'Cookie?', answer: 'Yes.' };
    assert.equal((await post('/faqs', faq, { headers: { cookie } })).status, 403);
    assert.equal((await post('/faqs', faq, { headers: { cookie, origin: 'https://evil.example' } })).status, 403);
    assert.equal((await post('/faqs', faq, { headers: { cookie, origin: 'http://localhost:3000' } })).status, 201);
    assert.equal((await post('/auth/login', { email: 'a@b.test', password: 'x' }, { headers: { origin: 'https://evil.example' } })).status, 403);
  });

  await t.test('permission matrix: pages come from the user, actions from the role', async () => {
    const viewer = await app.staff('viewer');
    const accountant = await app.staff('accountant');
    const admin = await app.staff('admin');
    const limited = await app.staff('admin', { email: 'limited@example.test', pages: ['faqs'] });
    const member = { name: 'Perm Member', phone: '01711111111' };
    assert.equal((await app.request('/members')).status, 401);
    await viewer.get('/members');
    assert.equal((await viewer.call('POST', '/members', member)).status, 403);
    assert.equal((await accountant.call('POST', '/members', member)).status, 403);
    const row = await admin.ok('POST', '/members', member);
    await accountant.ok('PATCH', `/members/${row.id}`, { address: 'Dhaka' });
    assert.equal((await accountant.call('DELETE', `/members/${row.id}`)).status, 403);
    assert.equal((await limited.call('GET', '/payments')).status, 403);
    await limited.get('/faqs');
    for (const path of ['/users', '/user-permissions', '/role-actions']) assert.equal((await admin.call('GET', path)).status, 403, path);
    assert.equal((await admin.call('PUT', '/role-actions', {})).status, 403);
    // A role change applies to the very next request.
    const roles = await root.get('/role-actions');
    await root.ok('PUT', '/role-actions', { ...roles, viewer: { ...roles.viewer, faqs: ['view', 'create'], messages: ['view'] } });
    await viewer.ok('POST', '/faqs', { question: 'Now?', answer: 'Allowed.' });
    await root.ok('POST', '/role-actions/reset', undefined, 200);
    assert.equal((await viewer.call('POST', '/faqs', { question: 'Again?', answer: 'No.' })).status, 403);
    // An inactive permission row removes every page.
    const permission = (await root.get(`/user-permissions?userId=${viewer.id}`))[0];
    await root.ok('PUT', `/user-permissions/${permission.id}`, { status: 'inactive' });
    assert.equal((await viewer.call('GET', '/members')).status, 403);
    const me = (await limited.call('GET', '/auth/me')).body.data;
    assert.deepEqual(me.pages, ['faqs']);
    assert.deepEqual(me.actions.faqs, ['view', 'create', 'update', 'delete']);
  });

  await t.test('the user list is for staff only; website accounts are not in it', async () => {
    await root.ok('POST', '/members', { name: 'Web Person', email: 'web@example.test', phone: '01755555555', status: 'active' });
    const signup = await app.request('/auth/signup', { method: 'POST', body: { name: 'Web Person', email: 'web@example.test', phone: '01755555555', password: PASSWORD, agreeToTerms: true } });
    const { id } = signup.body.data.user;
    const everyone = await root.get('/users?limit=500');
    assert.equal(everyone.some(user => user.id === id || user.role === 'member'), false);
    assert.equal(everyone.some(user => user.role === 'super_admin'), true);
    assert.equal(everyone.some(user => 'passwordHash' in user), false);
    assert.equal((await root.call('GET', '/users?role=member')).status, 422);
    assert.equal((await root.get('/users?role=viewer')).some(user => user.role !== 'viewer'), false);
    assert.equal((await root.call('GET', `/users/${id}`)).status, 404);
    assert.equal((await root.call('PATCH', `/users/${id}`, { role: 'admin' })).status, 404);
    assert.equal((await root.call('PUT', `/users/${id}/password`, { password: 'Another123' })).status, 404);
    assert.equal((await root.call('DELETE', `/users/${id}`)).status, 404);
    assert.equal((await root.call('POST', '/user-permissions', { userId: id, pages: ['faqs'] })).status, 422);
  });

  await t.test('one email can have an admin account and a website account', async () => {
    // A website account exists on web@example.test (the test above). An admin account can use the same email.
    const staff = await root.ok('POST', '/users', { name: 'Web Staff', email: 'web@example.test', role: 'viewer', status: 'active', password: 'Staff12345' });
    assert.equal(staff.role, 'viewer');
    assert.equal((await root.call('POST', '/users', { name: 'Again', email: 'web@example.test', role: 'admin', status: 'active', password: 'Staff12345' })).status, 409);
    // Each password opens its own account, and the audience picks it when both passwords are the same.
    const asStaff = await app.request('/auth/login', { method: 'POST', body: { email: 'web@example.test', password: 'Staff12345', audience: 'staff' } });
    assert.equal(asStaff.body.data.user.role, 'viewer');
    assert.equal((await app.request('/auth/login', { method: 'POST', body: { email: 'web@example.test', password: 'Staff12345', audience: 'member' } })).status, 401);
    const asMember = await app.request('/auth/login', { method: 'POST', body: { email: 'web@example.test', password: PASSWORD, audience: 'member' } });
    assert.equal(asMember.body.data.user.role, 'member');
    assert.equal((await app.request('/auth/login', { method: 'POST', body: { email: 'web@example.test', password: PASSWORD, audience: 'staff' } })).status, 401);
    // And the other way round: a website account on an email that already has an admin account.
    await root.ok('POST', '/users', { name: 'Admin First', email: 'both@example.test', role: 'accountant', status: 'active', password: 'Staff12345' });
    await root.ok('POST', '/members', { name: 'Admin First', email: 'both@example.test', phone: '01766666666', status: 'active' });
    const signup = await app.request('/auth/signup', { method: 'POST', body: { name: 'Admin First', email: 'both@example.test', phone: '01766666666', password: PASSWORD, agreeToTerms: true } });
    assert.equal(signup.status, 201, JSON.stringify(signup.body));
    assert.equal((await root.get('/users?limit=500')).filter(user => user.email === 'both@example.test').length, 1);
  });

  await t.test('users: temporary password, self protection and last super admin', async () => {
    const created = await root.ok('POST', '/users', { name: 'New Staff', email: 'new@example.test', role: 'accountant', status: 'active', password: 'Temp12345' });
    assert.equal(created.passwordHash, undefined);
    const fresh = await app.login('new@example.test', 'Temp12345');
    assert.equal((await fresh.call('GET', '/members')).body.error.code, 'PASSWORD_CHANGE_REQUIRED');
    const changed = await fresh.ok('POST', '/auth/change-password', { currentPassword: 'Temp12345', password: 'Better12345' }, 200);
    assert.equal((await fresh.call('GET', '/auth/me')).status, 401); // old session revoked
    await app.client(changed.accessToken).get('/auth/me');
    assert.equal((await root.call('DELETE', `/users/${root.id}`)).status, 409);
    assert.equal((await root.call('PATCH', `/users/${root.id}`, { status: 'inactive' })).status, 409);
    await root.ok('POST', '/user-permissions', { userId: created.id, pages: ['faqs', 'messages'] });
    await root.ok('DELETE', `/users/${created.id}`);
    assert.equal(await app.models.UserPermission.countDocuments({ userId: created.id }), 0);
    assert.equal((await app.client(changed.accessToken).call('GET', '/auth/me')).status, 401);
  });

  await t.test('refresh replaces the token; logout ends it', async () => {
    const first = await app.login('super_admin@example.test');
    const next = await first.ok('POST', '/auth/refresh', undefined, 200);
    assert.equal((await first.call('GET', '/auth/me')).status, 401);
    const second = app.client(next.accessToken);
    await second.get('/auth/me');
    await second.ok('POST', '/auth/logout', undefined, 200);
    assert.equal((await second.call('GET', '/auth/me')).status, 401);
  });

  await t.test('idle sessions expire after 30 minutes', async () => {
    const idle = await app.login('super_admin@example.test');
    await app.models.Session.updateMany({}, { lastSeenAt: new Date(Date.now() - 31 * 60 * 1000) });
    assert.equal((await idle.call('GET', '/auth/me')).status, 401);
  });

  await t.test('only a person with an approved Member Request can sign up and log in', async () => {
    const boss = await app.login('super_admin@example.test');
    await boss.ok('POST', '/members', { name: 'Other Member', phone: '01733333333', status: 'active', nid: '9999999999' });
    const apply = await post('/public/member-applications', { name: 'Real Member', phone: '01722222222', email: 'Real@Example.test', nid: '1234567890' });
    assert.equal(apply.status, 202, JSON.stringify(apply.body));
    const signup = { name: 'Real Member', email: 'real@example.test', phone: '+8801722222222', password: PASSWORD, agreeToTerms: true };
    assert.equal((await post('/auth/signup', { ...signup, role: 'super_admin' })).status, 422);
    const refused = async (body, why) => {
      const result = await post('/auth/signup', body);
      assert.deepEqual([result.status, result.body.error.code], [403, 'NOT_APPROVED'], why);
    };
    await refused(signup, 'before the admin approves');
    const lead = (await boss.get('/member-leads?search=real')).find(row => row.phone === '01722222222');
    const target = await boss.ok('POST', `/member-leads/${lead.id}/accept`);
    assert.equal(target.email, 'real@example.test');
    await refused({ ...signup, email: 'second@example.test' }, 'a different email');
    await refused({ ...signup, phone: '01799999999' }, 'a different number');
    await refused({ ...signup, phone: '01733333333' }, 'another member\'s number, who has no email on record');
    await refused({ ...signup, name: 'Stranger', email: 'stranger@example.test', phone: '01788888888' }, 'never sent a request');
    await boss.ok('PATCH', `/members/${target.id}/status`, { status: 'inactive' });
    await refused(signup, 'a deactivated member');
    await boss.ok('PATCH', `/members/${target.id}/status`, { status: 'active' });
    assert.equal(await app.models.User.countDocuments({ phone: '01722222222' }), 0);

    const created = await post('/auth/signup', signup);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual([created.body.data.user.role, created.body.data.user.membershipStatus, created.body.data.user.memberId], ['member', 'approved', target.id]);
    assert.equal((await post('/auth/signup', { ...signup, email: 'second@example.test' })).status, 409);
    const person = app.client(created.body.data.accessToken);
    for (const path of ['/payment-submissions', '/admin/payments', '/payments', '/dues', '/audit-logs', '/settings', '/faqs', '/users', '/member-leads']) {
      assert.equal((await person.call('GET', path)).status, 403, path);
    }
    const directory = await person.get('/members');
    assert.equal(directory.length >= 2, true);
    assert.equal(directory.some(row => 'nid' in row || 'address' in row || 'email' in row), false);
    // A member sees their own email, address and nominee, but never their NID or anyone else's contact details.
    const detail = await person.get(`/members/${target.id}`);
    assert.equal('nid' in detail || 'payments' in detail, false);
    assert.deepEqual(['email', 'address', 'nominee'].map(key => key in detail), [true, true, true]);
    const mine = (await person.get('/me/account')).member;
    assert.equal(mine.name, 'Real Member');
    assert.deepEqual(['email', 'address', 'nominee'].map(key => key in mine), [true, true, true]);
    const other = directory.find(row => row.id !== target.id);
    const otherDetail = await person.get(`/members/${other.id}`);
    assert.equal('nid' in otherDetail || 'email' in otherDetail || 'address' in otherDetail || 'nominee' in otherDetail, false);
    await person.get('/dashboard');
    await person.get('/reports/monthly');
    await person.get('/profit-sheet');

    const logIn = () => post('/auth/login', { identifier: 'real@example.test', password: PASSWORD });
    assert.equal((await logIn()).status, 200);
    const [account] = await boss.get('/member-accounts?status=approved&search=real');
    await boss.ok('POST', `/member-accounts/${account.id}/reject`, undefined, 200);
    assert.equal((await person.call('GET', '/members')).status, 403);
    const blocked = await logIn();
    assert.deepEqual([blocked.status, blocked.body.error.code, blocked.headers.get('set-cookie')], [403, 'ACCOUNT_NOT_APPROVED', null]);
    // A wrong password never reveals whether the account is approved.
    assert.equal((await post('/auth/login', { identifier: 'real@example.test', password: 'Wrong12345' })).status, 401);
    await boss.ok('POST', `/member-accounts/${account.id}/approve`, undefined, 200);
    assert.equal((await logIn()).status, 200);

    // An admin changing the member's mobile number or email must not lock the member out: the account follows.
    await boss.ok('PATCH', `/members/${target.id}`, { phone: '01744444444' });
    assert.equal((await logIn()).status, 200);
    assert.equal((await post('/auth/login', { identifier: '01744444444', password: PASSWORD })).status, 200);
    assert.equal((await post('/auth/login', { identifier: '01722222222', password: PASSWORD })).status, 401);
    await boss.ok('PATCH', `/members/${target.id}`, { email: 'real.new@example.test' });
    assert.equal((await post('/auth/login', { identifier: 'real.new@example.test', password: PASSWORD })).status, 200);
    assert.equal((await person.call('GET', '/members')).status, 200);
    await boss.ok('PATCH', `/members/${target.id}`, { email: 'real@example.test' });
    assert.equal((await logIn()).status, 200);
    // Deleting the member deletes their website account too, and the login stops working.
    const extra = await boss.ok('POST', '/members', { name: 'Leaver', phone: '01744000001', email: 'leaver@example.test', status: 'active' });
    const joined = await post('/auth/signup', { name: 'Leaver', email: 'leaver@example.test', phone: '01744000001', password: PASSWORD, agreeToTerms: true });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    await boss.ok('DELETE', `/members/${extra.id}`);
    assert.equal(await app.models.User.countDocuments({ email: 'leaver@example.test' }), 0);
    assert.equal(await app.models.Session.countDocuments({ userId: joined.body.data.user.id }), 0);
    assert.equal((await post('/auth/login', { identifier: 'leaver@example.test', password: PASSWORD })).status, 401);
  });

  await t.test('one-time code: same answer for any account, limited tries, never returned', async () => {
    const forgot = identifier => post('/auth/password/forgot', { identifier });
    const unknown = await forgot('ghost@example.test');
    const known = await forgot('real@example.test');
    assert.deepEqual([unknown.status, known.status], [202, 202]);
    assert.deepEqual(Object.keys(unknown.body.data), Object.keys(known.body.data));
    assert.equal(outbox.length, 1);
    assert.equal(JSON.stringify(known.body).includes(outbox[0].code), false);
    assert.equal((await forgot('real@example.test')).status, 429);
    const { resetToken } = known.body.data;
    const wrong = outbox[0].code === '000000' ? '111111' : '000000';
    assert.equal((await post('/auth/password/reset', { resetToken, password: 'Another123' })).status, 400);
    assert.match((await post('/auth/password/verify-otp', { resetToken, code: wrong })).body.message, /4 attempts left/);
    assert.equal((await post('/auth/password/verify-otp', { resetToken, code: outbox[0].code })).status, 200);
    assert.equal((await post('/auth/password/reset', { resetToken, password: 'Another123' })).status, 200);
    assert.equal((await post('/auth/password/reset', { resetToken, password: 'Another1234' })).status, 400);
    await app.login('real@example.test', 'Another123');
    // Five wrong guesses end the code.
    await app.models.PasswordReset.deleteMany({});
    const again = await forgot('real@example.test');
    for (let n = 0; n < 5; n++) await post('/auth/password/verify-otp', { resetToken: again.body.data.resetToken, code: '999999' === outbox.at(-1).code ? '888888' : '999999' });
    assert.equal((await post('/auth/password/verify-otp', { resetToken: again.body.data.resetToken, code: outbox.at(-1).code })).status, 400);
  });
});
