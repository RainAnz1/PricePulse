const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseProductUrl } = require('./dist/product-url');
const { scrapeTaobaoProduct } = require('./dist/taobao-product');
const sessions = require('./dist/sessions');

function taobaoPage(t) {
  const identity = parseProductUrl('https://item.taobao.com/item.htm?id=123456&skuId=222');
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
        url: () => identity.canonicalUrl,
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
