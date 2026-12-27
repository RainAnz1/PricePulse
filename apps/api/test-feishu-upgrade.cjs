const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { FeishuController, sendFeishuCard } = require('./dist/feishu');

const legacy = {
  webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-only-old',
  secret: 'mock-signing-key',
  enabled: false,
  notifyOnPriceDrop: false,
  notifyOnDelist: false,
  notifyOnSessionExpire: false,
  updatedAt: '2025-01-02T00:00:00.000Z',
  lastPushStatus: 'error',
  lastPushMessage: 'private diagnostic',
  extension: { label: 'local-only' },
};
const replacement = 'https://open.feishu.cn/open-apis/bot/v2/hook/test-only-new';
const browser = { get: name => ({ origin: 'https://pricepulse.invalid', host: 'pricepulse.invalid' })[name] };
const script = { get: () => undefined };

function fixture(t) {
  const previousRoot = process.env.LOCALAPPDATA;
  const root = mkdtempSync(join(tmpdir(), 'pricepulse-feishu-'));
  process.env.LOCALAPPDATA = root;
  t.after(() => {
    if (previousRoot === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousRoot;
    rmSync(root, { recursive: true, force: true });
  });
  const network = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ code: 0 }) }));
  const dir = join(root, 'PriceDrop', 'data');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'feishu.json');
  const write = text => writeFileSync(path, text);
  const read = () => readFileSync(path, 'utf8');
  write(JSON.stringify(legacy));
  return { controller: new FeishuController(), network, write, read };
}

test('legacy BOM configuration keeps credentials, disabled flags and private extensions across upgrades', async t => {
  const { controller, network, write, read } = fixture(t);
  const original = '\uFEFF' + JSON.stringify(legacy);
  write(original);
  const info = controller.getConfig();
  assert.equal(info.version, legacy.updatedAt);
  assert.equal(info.hasWebhook, true);
  assert.equal(info.hasSecret, true);
  assert.equal(read(), original);
  assert.equal((await sendFeishuCard({})).ok, false);
  assert.equal(network.mock.callCount(), 0);

  await controller.sendTest(browser, { expectedVersion: info.version });
  assert.equal(network.mock.calls[0].arguments[0], legacy.webhookUrl);
  assert.ok(JSON.parse(network.mock.calls[0].arguments[1].body).sign);
  assert.equal(controller.getConfig().version, info.version);
  assert.deepEqual(JSON.parse(read()).extension, legacy.extension);
  const saved = controller.updateConfig({ expectedVersion: info.version, webhookUrl: ' ', secret: '' }, browser);
  assert.notEqual(saved.version, info.version);
  assert.equal(saved.lastPushStatus, 'success');
  assert.equal(saved.lastPushKind, 'test');
  const disk = JSON.parse(read());
  for (const key of ['webhookUrl', 'secret', 'enabled', 'notifyOnPriceDrop', 'notifyOnDelist', 'notifyOnSessionExpire', 'extension']) {
    assert.deepEqual(disk[key], legacy[key]);
  }
  for (const key of ['webhookUrl', 'secret', 'lastPushMessage', 'extension']) {
    assert.equal(key in info, false);
    assert.equal(key in saved, false);
  }
});

test('unversioned and stale tabs cannot overwrite or send to a replacement robot', async t => {
  const { controller, network, read } = fixture(t);
  controller.updateConfig({ expectedVersion: legacy.updatedAt, webhookUrl: replacement, clearSecret: true }, browser);
  const current = read();
  for (const req of [browser, { get: name => name === 'sec-fetch-site' ? 'same-origin' : undefined }]) {
    assert.throws(() => controller.updateConfig(legacy, req), { status: 409, message: /刷新页面/ });
    await assert.rejects(controller.sendTest(req), { status: 409, message: /刷新页面/ });
  }
  const stale = { expectedVersion: legacy.updatedAt };
  assert.throws(() => controller.updateConfig({ ...stale, clearWebhook: true }, browser), { status: 409 });
  await assert.rejects(controller.sendTest(browser, stale), { status: 409 });
  assert.equal(network.mock.callCount(), 0);
  assert.equal(read(), current);
});

test('an explicit empty version works for a file without a timestamp and expires on the first edit', async t => {
  const { controller, write } = fixture(t);
  write(JSON.stringify({ webhookUrl: legacy.webhookUrl }));
  const version = controller.getConfig().version;
  assert.equal(version, '');
  await controller.sendTest(browser, { expectedVersion: version });
  const saved = controller.updateConfig({ expectedVersion: version, enabled: false }, browser);
  assert.ok(saved.version);
  assert.equal(saved.enabled, false);
  assert.throws(() => controller.updateConfig({ expectedVersion: version, enabled: true }, browser), { status: 409 });
});

test('scripts can still update and test, but ambiguous blanks require an explicit removal', async t => {
  const { controller, network, read } = fixture(t);
  const original = read();
  assert.throws(() => controller.updateConfig({ webhookUrl: '', secret: '' }, script), { status: 400, message: /clearWebhook/ });
  assert.throws(() => controller.updateConfig({ secret: ' ' }, script), { status: 400, message: /clearSecret/ });
  assert.equal(read(), original);
  assert.equal(controller.updateConfig({ notifyOnPriceDrop: true }, script).enabled, false);
  await controller.sendTest(script);
  assert.equal(network.mock.callCount(), 1);
  const unsigned = controller.updateConfig({ clearSecret: true, secret: '' }, script);
  assert.equal(unsigned.hasSecret, false);
  assert.equal(unsigned.hasWebhook, true);
  const changed = controller.updateConfig({ webhookUrl: replacement, secret: '', enabled: true }, script);
  assert.equal(changed.enabled, true);
  const removed = controller.updateConfig({ clearWebhook: true, webhookUrl: '' }, script);
  assert.equal(removed.hasWebhook, false);
  assert.equal(removed.enabled, false);
});

test('in-flight push results preserve later edits and never transfer to a different robot', async t => {
  const { controller, read } = fixture(t);
  const first = controller.sendTest(script);
  const edited = controller.updateConfig({ notifyOnDelist: true }, script);
  await first;
  assert.equal(controller.getConfig().version, edited.version);
  assert.equal(controller.getConfig().notifyOnDelist, true);
  assert.equal(controller.getConfig().lastPushStatus, 'success');

  const second = controller.sendTest(script);
  controller.updateConfig({ webhookUrl: replacement }, script);
  const replaced = read();
  await second;
  assert.equal(read(), replaced);
  assert.equal(controller.getConfig().lastPushStatus, undefined);
});

test('unreadable configuration blocks writes and deliveries, including late result writes', async t => {
  const { controller, network, read, write } = fixture(t);
  const pending = controller.sendTest(script);
  write('{');
  await pending;
  assert.equal(read(), '{');
  for (const broken of ['{', '[]', '{"enabled":"no"}', '{"secret":42}', '{"version":{}}']) {
    write(broken);
    assert.throws(() => controller.getConfig(), { status: 503 });
    assert.throws(() => controller.updateConfig({ webhookUrl: replacement }, script), { status: 503 });
    await assert.rejects(controller.sendTest(script), { status: 503 });
    assert.equal((await sendFeishuCard({}, true)).ok, false);
    assert.equal(read(), broken);
  }
  assert.equal(network.mock.callCount(), 1);
});
