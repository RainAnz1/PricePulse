import { BadRequestException } from '@nestjs/common';

export interface ProductIdentity {
  platform: 'jd' | 'taobao';
  id: string;
  skuId: string | null;
  canonicalUrl: string;
  isTmall?: boolean;
  hintTitle?: string;
}

function cleanExtractedTitle(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/-tmall\.com天猫.*$/i, '')
    .replace(/-淘宝网.*$/i, '')
    .replace(/【图片\s*价格\s*品牌\s*评论】-京东.*$/i, '')
    .trim();
  return cleaned.length >= 2 ? cleaned : undefined;
}

class InvalidSkuException extends BadRequestException {}

// 路径、参数别名和重复参数必须指向同一个编号。淘宝的商品和规格分开核对。
function readIdentifier(url: URL, names: RegExp, pathId?: string): string | null {
  const ids = new Set<string>();
  if (pathId !== undefined) ids.add(pathId);
  for (const [name, value] of url.searchParams) {
    if (names.test(name)) ids.add(value);
  }
  if (!ids.size) return null;
  const [id] = ids;
  if (ids.size !== 1 || !/^[1-9]\d*$/.test(id)) {
    throw new InvalidSkuException('商品编号或商品规格无效或不一致，请选好规格后重新复制链接');
  }
  return id;
}

function parseHttpUrl(input?: string): URL {
  if (typeof input !== 'string' || !input || input.length > 4096) throw new BadRequestException('请输入有效的商品链接');
  let url: URL;
  try {
    url = new URL(input.trim().replace(/&amp;/gi, '&'));
  } catch {
    throw new BadRequestException('请输入完整的商品链接');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new BadRequestException('请输入标准商品链接');
  }
  return url;
}

export function parseProductUrl(input?: string, hintTitle?: string): ProductIdentity {
  const url = parseHttpUrl(input);
  const host = url.hostname.toLowerCase();
  const jd = host === 'item.jd.com';
  const mobileJd = host === 'item.m.jd.com' || host === 'wqitem.jd.com';
  const isTmall = host.endsWith('tmall.com') || host.endsWith('tmall.hk');
  const taobao =
    host === 'item.taobao.com' ||
    host === 'detail.tmall.com' ||
    host === 'chaoshi.detail.tmall.com' ||
    host === 'detail.tmall.hk' ||
    host === 'detail.m.tmall.com' ||
    host === 'h5.m.taobao.com' ||
    host === 'main.m.taobao.com' ||
    host === 'a.m.taobao.com' ||
    host === 'world.taobao.com';

  if (!jd && !mobileJd && !taobao) {
    throw new BadRequestException('请使用京东、淘宝或天猫的标准商品详情链接');
  }

  if (jd || mobileJd) {
    const pathId = url.pathname.match(/\/(\d+)\.html$/i)?.[1];
    const id = readIdentifier(url, /^(?:id|wareId|sku|sku_?id)$/i, pathId);
    if (!id) throw new BadRequestException('无法识别京东商品 SKU ID');
    return {
      platform: 'jd',
      id,
      skuId: id,
      canonicalUrl: `https://item.jd.com/${id}.html`,
      hintTitle: cleanExtractedTitle(hintTitle),
    };
  }

  const pathId = url.pathname.match(/\/(?:i|item\/)(\d+)\.htm/i)?.[1];
  const id = readIdentifier(url, /^(?:id|itemId)$/i, pathId);
  const skuId = readIdentifier(url, /^sku_?id$/i);
  if (!id) throw new BadRequestException('无法识别淘宝或天猫商品 ID');

  const canonical = new URL(`https://${isTmall ? 'detail.tmall.com' : 'item.taobao.com'}/item.htm?id=${id}`);
  if (skuId) canonical.searchParams.set('skuId', skuId);

  return {
    platform: 'taobao',
    id,
    skuId,
    canonicalUrl: canonical.toString(),
    isTmall,
    hintTitle: cleanExtractedTitle(hintTitle),
  };
}

function trimShareSuffix(link: string): string {
  // 仅清理末段，保留前面参数中的中文商品名和标点，尤其是后面还有 skuId 的链接。
  const start = Math.max(link.indexOf('/', link.indexOf('://') + 3), link.lastIndexOf('?'), link.lastIndexOf('&'));
  if (start < 0) return link;
  const suffix = link.slice(start)
    .replace(/(?:[，。！？；：、…（）【】《》「」“”‘’\u200b]|[,(]?(?:复制|点击|打开|长按|立即查看)).*$/u, '')
    .replace(/[.,;!]+$/, '');
  return link.slice(0, start) + suffix;
}

export function extractProductLink(text: string): string | undefined {
  const match = text.match(/https?:\/\/[^\s"'<>)\]]+/i);
  return match ? trimShareSuffix(match[0]) : undefined;
}

function isShareHost(host: string): boolean {
  return ['3.cn', 'tb.cn', 'm.tb.cn', 'e.tb.cn'].includes(host) ||
    ['.jd.com', '.taobao.com', '.tmall.com', '.tmall.hk'].some(suffix => host.endsWith(suffix));
}

export async function resolveAndParseProductUrl(rawInput?: string): Promise<ProductIdentity> {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new BadRequestException('请输入有效的商品链接');
  }

  const trimmed = rawInput.trim();
  const mdMatch = trimmed.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/i);
  const bracketTitleMatch = trimmed.match(/「([^」]{2,120})」/);
  const hintTitle = cleanExtractedTitle(mdMatch?.[1] || bracketTitleMatch?.[1]);

  const candidate = mdMatch ? trimShareSuffix(mdMatch[2]) : extractProductLink(trimmed) ?? trimmed;

  try {
    return parseProductUrl(candidate, hintTitle);
  } catch (directError) {
    // 明确指定的规格有误时，不能再跳转到默认规格。
    if (directError instanceof InvalidSkuException) throw directError;
    let current = parseHttpUrl(candidate);
    if (!isShareHost(current.hostname)) throw directError;

    const signal = AbortSignal.timeout(10000);
    const visited = new Set<string>();
    try {
      let html = '';
      // Each redirect shares the same time budget. Stop as soon as the target is a detail URL.
      while (visited.size < 6 && isShareHost(current.hostname) && !visited.has(current.href)) {
        visited.add(current.href);
        const res = await fetch(current, {
          redirect: 'manual',
          signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          },
        });
        if (res.ok) {
          html = await res.text();
          break;
        }
        await res.body?.cancel();
        const location = res.headers.get('location');
        if (!location || ![301, 302, 303, 307, 308].includes(res.status)) break;
        current = parseHttpUrl(new URL(location, current).href);
        try {
          return parseProductUrl(current.href, hintTitle);
        } catch (error) {
          if (error instanceof InvalidSkuException) throw error;
        }
      }
      const htmlTitle = cleanExtractedTitle(html.match(/<title>([^<]+)<\/title>/i)?.[1]);
      const effectiveHint = hintTitle || (htmlTitle && !/登录|验证|跳转/.test(htmlTitle) ? htmlTitle : undefined);

      const hrlMatch =
        html.match(/hrl\s*=\s*['"](https?:\/\/[^'"]+)['"]/i) ||
        html.match(/var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i) ||
        html.match(/location\.href\s*=\s*['"](https?:\/\/[^'"]+)['"]/i) ||
        html.match(/https?:\/\/item\.(?:m\.)?jd\.com\/(?:product\/)?\d+\.html(?:\?[^"'\s<>]*)?/i) ||
        html.match(/https?:\/\/(?:detail\.tmall\.com|item\.taobao\.com)\/item\.htm\?[^"'\s<>]+/i) ||
        html.match(/https?:\/\/a\.m\.taobao\.com\/i\d+\.htm[^"'\s<>]*/i);
      if (hrlMatch) {
        const target = hrlMatch[1] || hrlMatch[0];
        return parseProductUrl(target, effectiveHint);
      }
    } catch (error) {
      if (error instanceof InvalidSkuException) throw error;
      if (signal.aborted) throw new BadRequestException('分享链接解析超时，请复制商品详情页链接重试');
    }
    throw new BadRequestException('未能从分享链接识别商品，请选好规格后复制详情页链接');
  }
}

