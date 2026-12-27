const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseProductUrl } = require('./dist/product-url');
const { scrapeTaobaoProduct } = require('./dist/taobao-product');
const sessions = require('./dist/sessions');

function taobaoPage(t, link = 'https://item.taobao.com/item.htm?id=123456&skuId=222') {
  const identity = parseProductUrl(link);
  let fixture;
  t.mock.method(sessions, 'getTaobaoHeadlessContext', async () => ({
    async newPage() {
      let capture;
      return {
        on(event, handler) { if (event === 'response') capture = handler; },
        off() {},
        async close() {},
        async route() {},
        async waitForTimeout() {},
        url: () => fixture.url ?? identity.canonicalUrl,
        async goto() {
          if (!fixture.data) return;
          await capture({
            url: () => 'https://h5api.m.taobao.com/h5/mtop.taobao.pcdetail.data.get/1.0/',
            text: async () => JSON.stringify({ ret: ['SUCCESS::ok'], data: fixture.data }),
          });
        },
        async evaluate(task) {
          if (String(task).includes('priceReady')) return { title: '测试商品', priceReady: true };
          return { title: '测试商品', priceTexts: [], bodySnippet: '', promoTexts: [], ...fixture.dom };
        },
      };
    },
  }));
  return input => {
    fixture = input;
    return scrapeTaobaoProduct(identity, new AbortController().signal, {});
  };
}

const unavailable = error => error.getResponse().code === 'TAOBAO_PRICE_UNAVAILABLE';

test('a stock-only entry can use the matching single-SKU page but never another selection', async t => {
  const collect = taobaoPage(t);
  const data = {
    skuCore: { sku2info: { 222: { quantity: '5' } } },
    componentsVO: { priceVO: { priceText: '123' } },
  };
  const dom = { priceTexts: ['135'] };
  assert.equal((await collect({ data, dom })).finalPrice, 123);
  const stockOnly = { skuCore: data.skuCore };
  assert.equal((await collect({ data: stockOnly, dom })).finalPrice, 135);
  data.skuCore.sku2info[222].quantity = '0';
  assert.equal((await collect({ data, dom })).inStock, false);
  for (const url of [
    'https://item.taobao.com/item.htm?id=123456&skuId=111',
    'https://item.taobao.com/item.htm?id=999999&skuId=222',
  ]) await assert.rejects(collect({ data, dom, url }), unavailable);
  const other = { skuCore: { sku2info: { 111: { quantity: 5 } } } };
  await assert.rejects(collect({ data: { ...data, ...other }, dom }), unavailable);
  data.componentsVO.priceVO.skuId = '111';
  await assert.rejects(collect({ data, dom }), unavailable);
  delete data.componentsVO.priceVO.skuId;
  data.skuCore.sku2info[111] = { quantity: 7 };
  await assert.rejects(collect({ data, dom }), unavailable);
});

test('an unspecified SKU can use only a complete common price with matching stock and promotions', async t => {
  const collect = taobaoPage(t, 'https://item.taobao.com/item.htm?id=123456');
  const sku = { price: { priceText: '159' }, subPrice: { priceText: '129', priceTitle: '券后价' }, quantity: 3 };
  const data = {
    skuBase: { skus: [{ skuId: '111' }, { skuId: '222' }] },
    skuCore: { sku2info: { 111: sku, 222: { ...sku, quantity: 7 } } },
  };
  const dom = { spec: '仅适用于 111 的规格', priceTexts: ['99'] };
  const product = await collect({ data, dom });
  assert.equal(product.pagePrice, 159);
  assert.equal(product.finalPrice, 129);
  assert.equal(product.couponPrice, 129);
  assert.notEqual(product.spec, dom.spec);
  const needsSelection = error => error.getResponse().code === 'TAOBAO_SKU_REQUIRED';
  for (const second of [
    undefined, { quantity: 7 }, { ...sku, quantity: undefined }, { ...sku, quantity: 0 },
    { ...sku, price: { priceText: '179' } }, { ...sku, subPrice: { priceText: '129', priceTitle: '会员价' } },
    { ...sku, subPrice: { priceText: '109', priceTitle: '券后价' } },
  ]) {
    data.skuCore.sku2info[222] = second;
    await assert.rejects(collect({ data, dom }), needsSelection);
  }
});

test('a selected SKU cannot inherit the aggregate price from a multi-SKU response or the page', async t => {
  const collect = taobaoPage(t);
  const data = {
    skuBase: { skus: [{ skuId: '111' }, { skuId: '222' }] },
    skuCore: { sku2info: { 0: { price: { priceText: '99' } } } },
    componentsVO: { priceVO: { priceText: '99' } },
  };
  const dom = { priceTexts: ['99'], bodySnippet: '券后价 ¥99' };
  await assert.rejects(collect({ data, dom }), unavailable);

  data.skuCore.sku2info['222'] = { price: { priceText: '199' }, quantity: '0' };
  const selected = await collect({ data, dom });
  assert.equal(selected.finalPrice, 199);
  assert.equal(selected.inStock, false);
});

test('a matching price block can quote either price in cents and retains its coupon label', async t => {
  const collect = taobaoPage(t);
  const priceVO = {
    skuId: '222',
    price: { priceMoney: 19900 },
    subPrice: { priceTitle: '券后价', priceMoney: 12900 },
  };
  const data = { componentsVO: { priceVO } };
  const offer = await collect({ data });
  assert.equal(offer.pagePrice, 199);
  assert.equal(offer.finalPrice, 129);
  assert.equal(offer.couponPrice, 129);

  priceVO.price = { priceText: '199' };
  assert.equal((await collect({ data })).finalPrice, 129);
});

test('separate DOM nodes for ranges or payment parts are not single-item prices', async t => {
  const collect = taobaoPage(t);
  const priceTexts = ['99', '199'];
  for (const bodySnippet of ['¥99 - ¥199', '券后 ¥99元至199元', '定金 ¥99 尾款 ¥199', '每期 ¥99 总计 ¥199', '¥99/期']) {
    await assert.rejects(collect({ dom: { priceTexts, bodySnippet } }), unavailable);
  }
  const sale = await collect({ dom: { priceTexts, bodySnippet: '售价 ¥199 每期 ¥99' } });
  assert.equal(sale.finalPrice, 199);
  const coupon = await collect({ dom: { priceTexts, bodySnippet: '券后价 ¥99 原价 ¥199' } });
  assert.equal(coupon.pagePrice, 199);
  assert.equal(coupon.finalPrice, 99);
  assert.equal(coupon.couponPrice, 99);
  const single = await collect({ dom: { priceTexts: ['129'], bodySnippet: '¥129 1-3天发货' } });
  assert.equal(single.finalPrice, 129);
});
