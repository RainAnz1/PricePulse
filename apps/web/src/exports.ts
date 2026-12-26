import type { MonitoredProduct } from './watchlist';

function download(filename: string, type: string, text: string): void {
  const link = document.createElement('a');
  try {
    link.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    link.download = filename;
    document.body.append(link);
    link.click();
  } catch {
    throw new Error('无法创建导出文件，请检查浏览器的下载设置');
  } finally {
    link.remove();
    // 等浏览器接管下载后再释放文件。
    if (link.href) window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

function productIdentity(product: MonitoredProduct) {
  const { id, skuId } = product;
  const validId = (value: string) => typeof value === 'string' && /^[1-9]\d*$/.test(value);
  if (!validId(id) || (skuId != null && !validId(skuId))) {
    throw new Error('商品编号或 SKU 不完整，无法导出');
  }

  // 新添加的商品可能以中文返回 platform。只使用监控项的身份字段，绝不复制原链接参数。
  const platform = product.platform === 'jd' || product.platform === 'taobao'
    ? product.platform : product.key?.split(':')[0];
  if (platform === 'jd') {
    if (skuId && skuId !== id) throw new Error('京东商品编号与 SKU 不一致，无法导出');
    return { name: '京东', url: `https://item.jd.com/${id}.html`, sku: id };
  }
  if (platform !== 'taobao') throw new Error('无法识别商品平台，暂不支持导出');
  let host: string;
  try {
    host = new URL(product.canonicalUrl).hostname;
  } catch {
    throw new Error('无法识别淘宝或天猫商品链接');
  }
  const tmall = /\.tmall\.(com|hk)$/.test(host);
  if (!tmall && !host.endsWith('.taobao.com')) throw new Error('无法识别淘宝或天猫商品链接');
  const url = new URL(`https://${tmall ? 'detail.tmall.com' : 'item.taobao.com'}/item.htm`);
  url.searchParams.set('id', id);
  if (skuId) url.searchParams.set('skuId', skuId);
  return { name: tmall ? '天猫' : '淘宝', url: url.href, sku: skuId };
}

export function exportWatchlistLinks(products: MonitoredProduct[]): void {
  if (!products.length) throw new Error('当前列表没有可导出的商品');
  const links = products.map(product => productIdentity(product).url);
  download('PricePulse-商品链接.txt', 'text/plain', links.join('\r\n'));
}

function csvText(value?: string | null): string {
  // 双引号只解决 CSV 分列。对公式前缀（含全角和前导空白）另行标记为文本。
  const text = String(value ?? '');
  const unsafe = /^[\s\p{Cf}\p{Cc}]*[=+@-]/u.test(text.normalize('NFKC')) || /^[\t\r\n]/.test(text);
  return `"${unsafe ? "'" : ''}${text.replace(/"/g, '""')}"`;
}

function price(value: number | null): string {
  return value != null && Number.isFinite(value) ? value.toFixed(2) : '';
}

// 按每条记录当时的本地时区偏移导出，与面板日期区间一致。
function sampleTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new Error('采集时间无效，无法导出历史记录');
  const offset = -date.getTimezoneOffset();
  const local = new Date(date.getTime() + offset * 60000).toISOString().slice(0, -1);
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
  return `${local}${offset < 0 ? '-' : '+'}${hours}:${minutes}`;
}

export function exportPriceHistory(product: MonitoredProduct, points: MonitoredProduct['priceHistory']): void {
  if (!points.length) throw new Error('所选日期内没有可导出的价格记录');
  const { name, sku, url } = productIdentity(product);
  const header = ['采集时间（含时区）', '页面标价（元）', '到手价（元）', '券后价（元）', '国补后价（元）',
    '库存状态', '备注', '平台', '商品 ID', 'SKU', '商品名称', '规格', '店铺', '商品链接'];
  // 用纯文本前缀防止 Excel 将长编号转为科学计数法或截断末位，不生成公式。
  const details = [name, `ID ${product.id}`, sku ? `SKU ${sku}` : '', product.title, product.spec, product.shopName, url]
    .map(csvText).join(',');
  const rows = points.map(point => [
    csvText(sampleTime(point.timestamp)), price(point.pagePrice), price(point.finalPrice),
    price(point.couponPrice), price(point.subsidyPrice),
    csvText(point.stockText || (point.inStock ? '在售' : '无货')), csvText(point.note), details,
  ].join(','));
  const suffix = sku && sku !== product.id ? `-${sku}` : '';
  const csv = '\uFEFF' + [header.map(csvText).join(','), ...rows].join('\r\n');
  download(`PricePulse-${product.id}${suffix}-价格历史.csv`, 'text/csv', csv);
}
