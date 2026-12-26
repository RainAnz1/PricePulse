import { BadRequestException } from '@nestjs/common';
import { extractProductLink, parseProductUrl } from './product-url';
import type { ProductIdentity } from './product-url';

export type WatchlistImportRow =
  | { line: number; status: 'ready'; identity: ProductIdentity; key: string; message?: never }
  | { line: number; status: 'duplicate'; identity: ProductIdentity; key: string; message: string }
  | { line: number; status: 'invalid'; identity?: never; key?: never; message: string };

// 批量导入只接受能在本地确定商品和规格的详情页，不展开短链，也不保留分享文案。
function parseDetail(link: string): ProductIdentity {
  const identity = parseProductUrl(link);
  const url = new URL(link.replace(/&amp;/gi, '&'));
  const jd = identity.platform === 'jd';
  const pathId = jd
    ? url.pathname.match(/^\/(?:product\/)?(\d+)\.html$/i)?.[1]
    : url.pathname.match(/^\/(?:i|item\/)(\d+)\.htm$/i)?.[1];
  const detailPath = jd
    ? /^\/(?:item\/view|ware\/view\.action)$/i
    : /^\/(?:item\.htm|awp\/core\/detail\.htm|detail\/index\.html)$/i;
  if (!pathId && !detailPath.test(url.pathname)) {
    throw new BadRequestException('请复制商品详情页链接');
  }

  const idParam = jd ? /^(?:id|wareId|sku|sku_?id)$/i : /^(?:id|itemId)$/i;
  if ((pathId && pathId !== identity.id) ||
      [...url.searchParams].some(([name, value]) => idParam.test(name) && value !== identity.id)) {
    throw new BadRequestException('链接中有不一致的商品或规格编号，请重新复制');
  }
  return identity;
}

export function planWatchlistImport(input: unknown, existing: ReadonlySet<string>): WatchlistImportRow[] {
  if (typeof input !== 'string' || !input.trim()) throw new BadRequestException('请粘贴商品详情页链接');
  const rows: WatchlistImportRow[] = [];
  const seen = new Set<string>();
  for (const [index, text] of input.split(/\r\n?|\n/).entries()) {
    if (!text.trim()) continue;
    if (rows.length >= 50) throw new BadRequestException('每次最多导入 50 个非空行');
    const line = index + 1;
    const link = extractProductLink(text);
    if (!link || (text.match(/https?:\/\//gi)?.length ?? 0) !== 1) {
      rows.push({ line, status: 'invalid', message: '每行请只放一条商品详情页链接' });
      continue;
    }
    try {
      const identity = parseDetail(link);
      const key = `${identity.platform}:${identity.id}:${identity.skuId || 'default'}`;
      if (existing.has(key) || seen.has(key)) {
        rows.push({ line, status: 'duplicate', identity, key, message: existing.has(key) ? '已在关注列表中' : '与本批前面的链接重复' });
      } else {
        seen.add(key);
        rows.push({ line, status: 'ready', identity, key });
      }
    } catch (error) {
      rows.push({
        line, status: 'invalid',
        message: error instanceof BadRequestException ? error.message : '请使用京东、淘宝或天猫商品详情页链接',
      });
    }
  }
  return rows;
}
