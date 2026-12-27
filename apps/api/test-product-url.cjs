const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseProductUrl, resolveAndParseProductUrl } = require('./dist/product-url');
const { planWatchlistImport } = require('./dist/watchlist-import');
const jd = parseProductUrl('https://item.jd.com/100413060348.html?ref=x');
assert.equal(jd.skuId, '100413060348');
assert.equal(jd.canonicalUrl, 'https://item.jd.com/100413060348.html');
const taobao = parseProductUrl('https://detail.tmall.com/item.htm?id=1005933865145&skuId=6165077234674&ref=x');
assert.equal(taobao.skuId, '6165077234674');
assert.equal(taobao.canonicalUrl, 'https://detail.tmall.com/item.htm?id=1005933865145&skuId=6165077234674');
assert.throws(() => parseProductUrl('https://detail.tmall.com/item.htm?id=0'));
assert.throws(() => parseProductUrl('https://item.jd.com.evil.test/100413060348.html'));
assert.throws(() => parseProductUrl('https://detail.tmall.com/item.htm?id=123&skuId=abc'), /商品规格/);
assert.throws(() => parseProductUrl('https://detail.tmall.com/item.htm?id=123&skuId=456&sku_id=789'), /商品规格/);
assert.equal(parseProductUrl('https://detail.tmall.com/item.htm?id=123').skuId, null);
assert.equal(parseProductUrl('https://item.taobao.com/item.htm?id=123&amp;sku_id=456').skuId, '456');
test('single add and import reject conflicting identifiers before resolving any short link', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected request'); });
  const links = [
    'https://item.jd.com/123.html?sku=456',
    'https://item.m.jd.com/product/123.html?skuId=456',
    'https://wqitem.jd.com/item/view?wareId=123&sku=456',
    'https://item.taobao.com/item.htm?id=12&itemId=34',
    'https://detail.tmall.com/item.htm?id=12&amp;id=34',
    'https://a.m.taobao.com/i12.htm?itemId=34',
    'https://item.taobao.com/item.htm?id=12&skuId=34&sku_id=56',
  ];
  const rows = planWatchlistImport(links.join('\n'), new Set());
  for (const [index, link] of links.entries()) {
    assert.throws(() => parseProductUrl(link), /不一致/);
    await assert.rejects(resolveAndParseProductUrl(link), /不一致/);
    assert.equal(rows[index].status, 'invalid');
  }
  assert.equal(request.mock.callCount(), 0);
});

test('matching aliases remain valid and short-link destinations use the same checks', async t => {
  const valid = 'https://item.jd.com/123.html?sku=123&wareId=123';
  const item = 'https://item.taobao.com/item.htm?id=12&itemId=12&skuId=34&sku_id=34';
  const rows = planWatchlistImport([valid, item].join('\n'), new Set());
  assert.deepEqual(rows.map(row => row.key), ['jd:123:123', 'taobao:12:34']);
  let landing = new Response(null, { status: 302, headers: { location: valid } });
  t.mock.method(globalThis, 'fetch', async () => landing);
  const short = 'https://3.cn/fixture';
  assert.equal((await resolveAndParseProductUrl(short)).id, '123');
  landing = new Response('<a href="https://item.jd.com/123.html?sku=456">查看</a>');
  await assert.rejects(resolveAndParseProductUrl(short), /不一致/);
});

