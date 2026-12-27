const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { ProductsController } = require('./dist/products');
const feishu = require('./dist/feishu');

const req = { get: () => undefined };
const jd = 'https://item.jd.com/12345678.html';

function watchlist(t) {
  const previousRoot = process.env.LOCALAPPDATA;
  const root = mkdtempSync(join(tmpdir(), 'pricepulse-watchlist-'));
  process.env.LOCALAPPDATA = root;
  const controller = new ProductsController();
  t.after(() => {
    controller.onModuleDestroy();
    if (previousRoot === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousRoot;
    rmSync(root, { recursive: true, force: true });
  });

  const start = Date.parse('2026-11-27T00:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const setMinute = minute => t.mock.timers.setTime(start + minute * 60 * 1000);
  let poll;
  t.mock.method(globalThis, 'setInterval', (callback, interval) => {
    assert.equal(interval, 60 * 1000);
    poll = callback;
    return { unref() {} };
  });
  const tick = minute => {
    setMinute(minute);
    return poll();
  };

  const visited = [];
  const quote = { finalPrice: 100, inStock: true };
  const scrape = async ({ skuId }) => {
    visited.push(skuId);
    const { wait, error, inStock, finalPrice } = quote;
    if (wait) await wait;
    if (error) throw error;
    return {
      title: '测试商品', imageUrl: '', shopName: '测试店铺', brandName: '测试品牌', spec: '默认规格',
      category: '', inStock, stockText: inStock ? '现货' : '无货',
      pagePrice: 159, finalPrice, couponPrice: null, subsidyPrice: null,
      coupons: [], couponDiscount: 0, hasSubsidy: false, subsidyLabel: null, subsidyDiscount: 0,
    };
  };
  t.mock.method(require('./dist/jd-product'), 'scrapeJdProduct', scrape);
  t.mock.method(require('./dist/taobao-product'), 'scrapeTaobaoProduct', scrape);
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request'); });
  const prices = t.mock.method(feishu, 'notifyPriceDropToFeishu', async () => ({ ok: true }));
  const delists = t.mock.method(feishu, 'notifyDelistToFeishu', async () => ({ ok: true }));
  controller.onModuleInit();
  return { controller, tick, setMinute, visited, quote, network, prices, delists };
}

test('import previews locally, keeps distinct SKUs and samples only one pending item per minute', async t => {
  const { controller, tick, visited, network } = watchlist(t);
  const text = [
    jd, 'https://item.m.jd.com/product/12345678.html', 'https://3.cn/short',
    'https://item.taobao.com/item.htm?id=123456&skuId=4321',
    'https://item.taobao.com/item.htm?id=123456&skuId=4322',
  ].join('\n');
  const preview = controller.importLinks({ text }, req);
  assert.deepEqual(preview.rows.map(row => row.status), ['ready', 'duplicate', 'invalid', 'ready', 'ready']);
  assert.equal(preview.added, 0);
  assert.deepEqual(controller.list().products, []);
  assert.equal(controller.importLinks({ text, confirm: true }, req).added, 3);
  assert.equal(controller.importLinks({ text, confirm: true }, req).added, 0);
  const products = controller.list().products;
  assert.equal(products.length, 3);
  assert.ok(products.every(item => !item.priceHistory.length && item.finalPrice === null));
  assert.deepEqual(visited, []);
  assert.equal(network.mock.callCount(), 0);

  await controller.refreshOne(products.find(item => item.platform === 'jd').key, req);
  assert.deepEqual(visited, ['12345678']);
  await tick(1);
  assert.equal(visited.length, 2);
  await tick(2);
  assert.deepEqual(visited.slice(1).sort(), ['4321', '4322']);
  await tick(59);
  assert.equal(visited.length, 3);
  await tick(60);
  assert.deepEqual(visited.slice(3), ['12345678']);
});

test('a longer interval applies after the first sample and after a failed scheduled attempt', async t => {
  const { controller, tick, visited, quote } = watchlist(t);
  controller.importLinks({ text: jd, confirm: true }, req);
  const [{ key }] = controller.list().products;
  const save = intervalHours => controller.setPreferences(key, { intervalHours, onlyNewLow: false }, req);
  assert.throws(() => save(2), { status: 400 });
  for (const hours of [6, 12, 24, 1, 3]) assert.equal(save(hours).product.intervalHours ?? 1, hours);
  assert.throws(() => controller.setPreferences(key, {
    intervalHours: 6, onlyNewLow: false, expectedIntervalHours: 1,
  }, req), { status: 409 });

  await tick(1);
  assert.equal(visited.length, 1);
  await tick(180);
  assert.equal(visited.length, 1);
  quote.error = new Error('collection failed');
  await tick(181);
  assert.equal(visited.length, 2);
  assert.equal(controller.list().products[0].priceHistory.length, 1);
  delete quote.error;
  await tick(360);
  assert.equal(visited.length, 2);
  await tick(361);
  assert.equal(controller.list().products[0].priceHistory.length, 2);
});

test('only-new-low alerts ignore ordinary drops and ties without suppressing target or delist alerts', async t => {
  const { controller, setMinute, quote, prices, delists } = watchlist(t);
  controller.importLinks({ text: jd, confirm: true }, req);
  const [{ key }] = controller.list().products;
  controller.setPreferences(key, { intervalHours: 1, onlyNewLow: true }, req);
  let minute = 0;
  async function refresh(finalPrice, inStock = true) {
    setMinute(++minute);
    Object.assign(quote, { finalPrice, inStock });
    return controller.refreshOne(key, req);
  }

  for (const price of [100, 130, 110, 100, null]) await refresh(price);
  assert.equal(prices.mock.callCount(), 0);
  await refresh(90);
  assert.equal(prices.mock.callCount(), 1);
  const low = prices.mock.calls[0].arguments[0];
  assert.equal(low.currentFinalPrice, 90);
  assert.equal(low.isNewAllTimeLow, true);

  await refresh(130);
  controller.setTarget(key, { targetPrice: 115 }, req);
  await refresh(110);
  await refresh(105);
  const { product } = await refresh(70, false);
  assert.equal(prices.mock.callCount(), 2);
  assert.equal(prices.mock.calls[1].arguments[0].targetPrice, 115);
  assert.equal(delists.mock.callCount(), 1);
  assert.equal(product.allTimeLow, 90);
});

test('a pause invalidates in-flight samples and an immediate refresh after resume uses a new job', async t => {
  const { controller, quote, prices, tick, visited } = watchlist(t);
  controller.importLinks({ text: jd, confirm: true }, req);
  const [{ key }] = controller.list().products;
  const initial = await controller.refreshOne(key, req);
  assert.equal(initial.product.spec, '默认规格');
  let release;
  quote.finalPrice = 50;
  quote.wait = new Promise(resolve => { release = resolve; });
  const oldScan = tick(60);
  assert.equal(visited.length, 2);
  controller.setMonitoring(key, { paused: true }, req);
  const resumed = controller.setMonitoring(key, { paused: false }, req);
  assert.equal(resumed.product.awaitingRefresh, true);
  delete quote.wait;
  quote.finalPrice = 125;
  const freshScan = controller.refreshOne(key, req);
  await new Promise(resolve => setImmediate(resolve));
  release();
  await oldScan;
  const { product } = await freshScan;
  assert.deepEqual(product.priceHistory.map(point => point.finalPrice), [100, 125]);
  assert.equal(visited.length, 3);
  assert.equal(prices.mock.callCount(), 0);
  assert.equal(product.lastCollectionError, undefined);
  assert.equal(product.awaitingRefresh, undefined);
});

test('only a confirmed rejection can retry, once, on a later scheduled target match', async t => {
  const { controller, quote, prices, tick, setMinute } = watchlist(t);
  const { key } = await controller.parse(jd, req);
  controller.setTarget(key, { targetPrice: 90 }, req);
  prices.mock.mockImplementation(async () => ({ ok: false, status: 'error', configVersion: 'fixture' }));
  setMinute(1);
  quote.finalPrice = 90;
  await controller.refreshOne(key, req);
  setMinute(2);
  await controller.refreshOne(key, req);
  assert.equal(prices.mock.callCount(), 1);
  quote.finalPrice = null;
  await tick(62);
  assert.equal(prices.mock.callCount(), 1);
  quote.finalPrice = 85;
  await tick(122);
  assert.equal(prices.mock.calls[1].arguments[2], 'fixture');
  await tick(182);
  assert.equal(prices.mock.callCount(), 2);
  quote.finalPrice = 100;
  await tick(242);
  prices.mock.mockImplementation(async () => ({ ok: false, status: 'unknown', configVersion: 'fixture' }));
  quote.finalPrice = 85;
  await tick(302);
  await tick(362);
  assert.equal(prices.mock.callCount(), 3);
});

test('replacing a target while delivery is pending never re-arms the old notification', async t => {
  const { controller, quote, prices, tick, setMinute } = watchlist(t);
  const { key } = await controller.parse(jd, req);
  controller.setTarget(key, { targetPrice: 95 }, req);
  prices.mock.mockImplementation(async () => {
    controller.setTarget(key, { targetPrice: null }, req);
    controller.setTarget(key, { targetPrice: 95 }, req);
    return { ok: false, status: 'error', configVersion: 'fixture' };
  });
  setMinute(1);
  quote.finalPrice = 90;
  const { product } = await controller.refreshOne(key, req);
  assert.equal(product.targetRetryVersion, undefined);
  await tick(61);
  assert.equal(prices.mock.callCount(), 1);
});
