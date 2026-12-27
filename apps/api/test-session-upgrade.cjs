const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { test } = require('node:test');
const {
  SessionsController,
  ensureJdContextCookies, getJdSessionFilePath, loadPersistedJdSession, runJdSessionKeepAlive, savePersistedJdSession,
  ensureTaobaoContextCookies, getTaobaoSessionFilePath, loadPersistedTaobaoSession, runTaobaoSessionKeepAlive, savePersistedTaobaoSession,
} = require('./dist/sessions');

function sessionFiles(t) {
  const previous = process.env.LOCALAPPDATA;
  const root = mkdtempSync(join(tmpdir(), 'pricepulse-session-upgrade-'));
  process.env.LOCALAPPDATA = root;
  t.after(() => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(dirname(getJdSessionFilePath()), { recursive: true });
  return { jd: getJdSessionFilePath(), taobao: getTaobaoSessionFilePath() };
}

const cookie = (name, value, domain) => ({
  name, value, domain, path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax',
});

async function restoredCookies(restore, existing = []) {
  const added = [];
  await restore({
    cookies: async () => existing,
    addCookies: async items => { added.push(...items); },
  });
  return added;
}

test('JD restores a BOM session and only rotates unambiguous matching browser cookies', async t => {
  const { jd } = sessionFiles(t);
  const thor = cookie('thor', 'old', '.jd.com');
  const unchanged = [
    cookie('pt_key', 'mobile', '.jd.com'), cookie('pt_pin', 'fixture', '.jd.com'),
    cookie('multi', 'same', '.jd.com'), cookie('multi', 'same', 'passport.jd.com'),
    cookie('other', 'different', '.jd.com'),
  ];
  const original = {
    platform: 'jd', pin: 'fixture', source: 'sms', updatedAt: '2026-01-01T00:00:00.000Z',
    cookies: { thor: 'old', pt_key: 'mobile', pt_pin: 'fixture', multi: 'same', other: 'older' },
    cookieList: [thor, ...unchanged], keepAliveCount: 4, hadValidAuth: true, extension: { retained: true },
  };
  writeFileSync(jd, '\uFEFF' + JSON.stringify(original));
  let sent;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    sent = options.headers.Cookie;
    return Response.json({ Identity: { IsAuthenticated: true, Name: 'fixture', Unick: '测试账号' } }, {
      headers: [['Set-Cookie', 'thor=renewed'], ['Set-Cookie', 'multi=new'], ['Set-Cookie', 'other=new']],
    });
  });
  assert.equal((await runJdSessionKeepAlive()).state, 'logged_in');
  assert.match(sent, /thor=old/);
  const saved = loadPersistedJdSession();
  assert.equal(saved.cookies.thor, 'renewed');
  assert.equal(saved.cookies.pt_key, 'mobile');
  assert.equal(saved.keepAliveCount, 5);
  assert.deepEqual(saved.extension, original.extension);
  assert.equal(saved.updatedAt, original.updatedAt);
  assert.equal(saved.source, 'sms');
  const renewed = { ...thor, value: 'renewed' };
  assert.deepEqual(saved.cookieList, [renewed, ...unchanged]);
  assert.deepEqual(await restoredCookies(ensureJdContextCookies), saved.cookieList);
  const existing = [{ ...thor, value: 'newer-in-browser' }];
  assert.deepEqual(await restoredCookies(ensureJdContextCookies, existing), unchanged);

  const expired = '\uFEFF' + JSON.stringify({
    ...original, authExpiredAt: original.updatedAt, expiredNotifiedAt: original.updatedAt,
  });
  writeFileSync(jd, expired);
  assert.equal((await runJdSessionKeepAlive()).state, 'login_required');
  assert.equal(readFileSync(jd, 'utf8'), expired);
});

test('Taobao accepts rotation alongside cleanup of an absent field but preserves the session on rejection', async t => {
  const { taobao } = sessionFiles(t);
  const auth = cookie('sgcookie', 'old', '.taobao.com');
  const identity = cookie('unb', '123', '.taobao.com');
  writeFileSync(taobao, '\uFEFF' + JSON.stringify({
    platform: 'taobao', uid: '123', nick: '测试账号', cookies: { sgcookie: 'old', unb: '123' },
    cookieList: [auth, identity], updatedAt: '2026-01-01T00:00:00.000Z',
  }));
  let response = new Response(null, {
    headers: [['Set-Cookie', '_nk_=gone; Max-Age=0'], ['Set-Cookie', 'sgcookie=renewed']],
  });
  t.mock.method(globalThis, 'fetch', async () => response);
  assert.equal((await runTaobaoSessionKeepAlive()).ok, true);
  assert.deepEqual(loadPersistedTaobaoSession().cookies, { sgcookie: 'renewed', unb: '123' });
  assert.deepEqual(await restoredCookies(ensureTaobaoContextCookies), [{ ...auth, value: 'renewed' }, identity]);
  const saved = readFileSync(taobao, 'utf8');
  for (const rejected of [
    new Response(null, { headers: { 'Set-Cookie': 'sgcookie=old; Max-Age=0' } }),
    new Response(null, { headers: { 'Set-Cookie': 'unb=456' } }),
    new Response(null, { status: 302, headers: { Location: 'https://login.taobao.com/' } }),
  ]) {
    response = rejected;
    assert.equal((await runTaobaoSessionKeepAlive()).ok, false);
    assert.equal(readFileSync(taobao, 'utf8'), saved);
  }
});

test('unreadable sessions survive attempted saves until explicit logout', async t => {
  const { jd, taobao } = sessionFiles(t);
  const controller = new SessionsController();
  const req = { get: () => undefined };
  for (const [file, load, save, logout, cookies] of [
    [jd, loadPersistedJdSession, savePersistedJdSession, () => controller.logoutJd(req), { thor: 'new' }],
    [taobao, loadPersistedTaobaoSession, savePersistedTaobaoSession, () => controller.logoutTaobao(req), { unb: '123', sgcookie: 'new' }],
  ]) {
    assert.equal(load(true), null);
    for (const damaged of ['{"cookies":', '{"cookies":["invalid"]}', '{"cookies":{"token":"old"},"cookieList":[null]}']) {
      writeFileSync(file, damaged);
      assert.equal(load(), null);
      const status = file === jd ? await controller.getJdStatus() : await controller.getTaobaoStatus();
      assert.equal(status.state, 'unverified');
      assert.equal(status.canClearSession, true);
      assert.throws(() => save({ cookies }), { status: 503 });
      assert.equal(readFileSync(file, 'utf8'), damaged);
    }
    await logout();
    assert.equal(load(true), null);
    assert.deepEqual(save({ cookies }).cookies, cookies);
  }
});

test('missing files do not wipe an old browser profile, explicit idle logout clears just that platform', async t => {
  sessionFiles(t);
  const controller = new SessionsController();
  const browser = [cookie('thor', 'fixture', '.jd.com'), cookie('unb', 'fixture', '.taobao.com')];
  const removed = [];
  const context = {
    cookies: async () => browser,
    clearCookies: async ({ domain }) => {
      for (const entry of browser) if (domain.test(entry.domain)) removed.push(entry.name);
    },
  };
  await ensureJdContextCookies(context);
  await ensureTaobaoContextCookies(context);
  assert.deepEqual(removed, []);
  await controller.logoutJd({ get: () => undefined });
  await ensureJdContextCookies(context);
  await ensureTaobaoContextCookies(context);
  assert.deepEqual(removed, ['thor']);
  savePersistedJdSession({ cookies: { thor: 'new' } });
  await ensureJdContextCookies(context);
  assert.deepEqual(removed, ['thor']);
});
