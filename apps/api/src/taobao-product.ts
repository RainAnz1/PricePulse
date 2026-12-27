import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response as BrowserResponse } from 'playwright';
import {
  closeProductPageOnTimeout, evaluateCouponsAndSubsidy, normalizeImageUrl, parseCleanNumericPrice, priceAmount, productLogger,
} from './product-collection';
import type { CollectedProduct } from './product-collection';
import type { ProductIdentity } from './product-url';
import { getTaobaoHeadlessContext } from './sessions';
import { holdTaobaoVerification, isRequestedTaobaoPage, isTaobaoVerificationTitle, stopTaobaoVerificationCapture } from './taobao-verification';
import type { TaobaoVerification, verificationAccess } from './taobao-verification';

interface ParsedTaobaoDetail {
  requiresSkuQuote: boolean;
  requiresSelection: boolean;
  sharedQuote?: boolean;
  title: string;
  imageUrl: string;
  shopName: string;
  brandName: string;
  spec: string;
  pagePrice: number;
  finalPrice: number;
  couponPrice: number;
  subsidyDiscount: number;
  subsidyLabel: string | null;
  inStock: boolean;
  stockText: string;
  rawText: string;
}

const taobaoOffer = new RegExp(String.raw`((?:国补|政府补贴|国家补贴)(?:领后|后|到手)?价|(?:领)?券后(?:到手)?价?|到手价|补贴价|折后价?)\s*[:：]?\s*[¥￥]?\s*${priceAmount}`);
const taobaoReference = new RegExp(String.raw`(?:优惠前|原价|日常价)\s*[:：]?\s*[¥￥]?\s*${priceAmount}`);
const taobaoCurrency = new RegExp(String.raw`^(售价|现价|价格|商品价|淘宝价|天猫价)?\s*[:：]?\s*[¥￥]\s*${priceAmount}`);

const priceRange = /(\d[\d.,]*)\s*元?\s*(?:起|[-~～—–至]\s*[¥￥]?\s*(\d[\d.,]*))/g;
const paymentPart = /月供|每期|[／/]\s*期|分期付款|定金|尾款/;

type TaobaoPrice = { priceText?: string; priceMoney?: number; priceTitle?: string };
type TaobaoSku = { price?: TaobaoPrice; subPrice?: TaobaoPrice; quantity?: number | string; quantityText?: string };

function taobaoAmount(price?: TaobaoPrice): number {
  // 这些数字是支付拆分或减免金额，不能用作单件商品的报价。
  const title = String(price?.priceTitle ?? '').trim();
  if (paymentPart.test(title) || /已省|可省|优惠金额|券面额|补贴金额|(?:立减|直降)$/.test(title)) return 0;
  const text = String(price?.priceText ?? '').trim();
  if (text && !/[?？*\uE000-\uF8FF]/.test(text)) return parseCleanNumericPrice(text);
  const cents = Number(price?.priceMoney);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : 0;
}

function taobaoQuote(primary: TaobaoPrice | undefined, fallback: TaobaoPrice | undefined) {
  const amount = taobaoAmount(primary);
  return amount
    ? { amount, title: primary?.priceTitle }
    : { amount: taobaoAmount(fallback), title: fallback?.priceTitle };
}

// 无汇总报价时，仅接受所有已知规格都能证实的同一报价。不能挑一个规格作为默认项。
function commonSkuPrice(ids: Set<string>, entries: Record<string, TaobaoSku>): TaobaoSku | undefined {
  let common: TaobaoSku | undefined;
  for (const id of ids) {
    const sku = entries[id];
    if (!sku || !taobaoAmount(sku.price) || !/^\d+$/.test(String(sku.quantity))) return;
    if (sku.subPrice && (!taobaoAmount(sku.subPrice) || !sku.subPrice.priceTitle)) return;
    if (Object.keys(sku).some(key => !['price', 'subPrice', 'quantity', 'quantityText', 'skuId'].includes(key))) return;
    const quote = {
      price: sku.price, subPrice: sku.subPrice, quantityText: sku.quantityText,
      quantity: Number(sku.quantity) === 0 ? 0 : undefined,
    };
    if (common && JSON.stringify(common) !== JSON.stringify(quote)) return;
    common = quote;
  }
  return common;
}

function subsidyTitle(title: unknown): string | null {
  return typeof title === 'string' && /(?:国补|政府补贴|国家补贴)(?:领后|后|到手)?价/.test(title)
    ? title : null;
}

function couponQuote(title: unknown, price: number): number {
  return typeof title === 'string' && /券后(?:到手)?价?\s*$/.test(title) ? price : 0;
}

function parseTaobaoMtopJson(rawText: string, identity: ProductIdentity): Partial<ParsedTaobaoDetail> | null {
  try {
    let jsonStr = rawText.trim();
    const jsonpMatch = jsonStr.match(/^[a-zA-Z0-9_$]+\(([\s\S]*)\)\s*;?$/);
    if (jsonpMatch?.[1]) {
      jsonStr = jsonpMatch[1];
    }
    const root = JSON.parse(jsonStr) as { data?: Record<string, unknown>; ret?: string[] };
    const data = root?.data;
    if (!data || typeof data !== 'object') return null;

    // 部分 MTOP 接口在 data.apiStack[0].value 中嵌套详情 JSON
    let detailData: Record<string, unknown> = data;
    if (Array.isArray(data.apiStack) && data.apiStack[0]?.value) {
      try {
        const stackVal =
          typeof data.apiStack[0].value === 'string'
            ? (JSON.parse(data.apiStack[0].value) as Record<string, unknown>)
            : (data.apiStack[0].value as Record<string, unknown>);
        detailData = { ...data, ...stackVal };
      } catch {
        // ignore
      }
    }

    const item = (detailData.item || (data.item as Record<string, unknown>) || {}) as Record<string, unknown>;
    const itemId = item.itemId ?? detailData.itemId;
    if (itemId != null && String(itemId) !== identity.id) return null;
    const targetSkuId = identity.skuId;
    const seller = (detailData.seller || (data.seller as Record<string, unknown>) || {}) as Record<string, unknown>;
    const componentsVO = (detailData.componentsVO || {}) as Record<string, Record<string, unknown>>;

    const title =
      (item.title as string) ||
      (componentsVO.titleVO?.title as string) ||
      '';
    const images = Array.isArray(item.images) ? (item.images as string[]) : [];
    let imageUrl = normalizeImageUrl(images[0] || '');
    const shopName =
      (seller.shopName as string) ||
      (seller.sellerNick as string) ||
      (componentsVO.shopVO?.shopName as string) ||
      '';

    // 解析 SKU 规格名称与对应规格图片
    let spec = '';
    const skuBase = (detailData.skuBase || data.skuBase || {}) as {
      skus?: Array<{ skuId?: string; propPath?: string }>;
      props?: Array<{
        pid?: string | number;
        name?: string;
        values?: Array<{ vid?: string | number; name?: string; image?: string }>;
      }>;
    };

    if (targetSkuId && Array.isArray(skuBase.skus) && Array.isArray(skuBase.props)) {
      const matchedSku = skuBase.skus.find(s => String(s.skuId) === String(targetSkuId));
      if (matchedSku?.propPath) {
        const propPairs = matchedSku.propPath.split(';').filter(Boolean);
        const specNames: string[] = [];
        for (const pair of propPairs) {
          const [pid, vid] = pair.split(':');
          const propGroup = skuBase.props.find(p => String(p.pid) === String(pid));
          const propVal = propGroup?.values?.find(v => String(v.vid) === String(vid));
          if (propVal?.name) specNames.push(propVal.name);
          if (propVal?.image) imageUrl = normalizeImageUrl(propVal.image);
        }
        if (specNames.length > 0) {
          spec = specNames.join(' · ');
        }
      }
    }

    // 解析 SKU 价格（支持 skuCore.sku2info[skuId]、priceSectionData、componentsVO.priceVO）
    let pagePrice = 0;
    let finalPrice = 0;
    let couponPrice = 0;
    let subsidyLabel: string | null = null;

    const skuCore = (detailData.skuCore || {}) as { sku2info?: Record<string, TaobaoSku> };

    const skuInfoMap = skuCore.sku2info || {};
    const pricedSkuIds = Object.keys(skuInfoMap).filter(id => id !== '0');
    const skuIds = Array.isArray(skuBase.skus)
      ? skuBase.skus.flatMap(sku => sku.skuId && sku.skuId !== '0' ? [String(sku.skuId)] : [])
      : [];
    const knownSkuIds = new Set([...skuIds, ...pricedSkuIds]);
    const multipleSkus = knownSkuIds.size > 1;
    if (!targetSkuId && multipleSkus) {
      // 部分商品把最低规格价放在 0 号汇总项。各规格有明确价差时，不能拿它当默认报价。
      const offers = new Set<number>();
      for (const id of pricedSkuIds) {
        const sku = skuInfoMap[id];
        const prices = [taobaoAmount(sku?.price), taobaoAmount(sku?.subPrice)].filter(amount => amount > 0);
        if (prices.length) offers.add(Math.min(...prices));
        if (offers.size > 1) return { requiresSelection: true };
      }
    }
    const shared = !targetSkuId && multipleSkus && !skuInfoMap['0'] && !componentsVO.priceVO && !detailData.priceSectionData
      ? commonSkuPrice(knownSkuIds, skuInfoMap) : undefined;
    const targetInfo = targetSkuId ? skuInfoMap[targetSkuId] :
      skuInfoMap['0'] ?? shared ?? (!multipleSkus && pricedSkuIds.length === 1 ? skuInfoMap[pricedSkuIds[0]] : undefined);
    if (targetInfo) {
      const mainP = taobaoAmount(targetInfo.price);
      const subP = taobaoAmount(targetInfo.subPrice);

      if (mainP > 0 && subP > 0) {
        pagePrice = Math.max(mainP, subP);
        finalPrice = Math.min(mainP, subP);
      } else if (mainP > 0 || (targetSkuId && subP > 0)) {
        pagePrice = mainP || subP;
        finalPrice = pagePrice;
      }
      subsidyLabel = subsidyTitle(finalPrice === subP ? targetInfo.subPrice?.priceTitle : targetInfo.price?.priceTitle);
      couponPrice = couponQuote(targetInfo.subPrice?.priceTitle, subP) || couponQuote(targetInfo.price?.priceTitle, mainP);
    }

    const priceVO = (componentsVO.priceVO || detailData.priceSectionData || {}) as TaobaoPrice & {
      skuId?: string | number;
      price?: TaobaoPrice;
      subPrice?: TaobaoPrice;
      finalPrice?: TaobaoPrice;
    };
    // 多规格商品即使列出了目标 SKU，也不能把未标明规格的汇总价记到它名下。
    const hasPriceSku = priceVO.skuId != null && String(priceVO.skuId) !== '0';
    // 唯一的目标规格可能只提供库存，单价另在同一详情页的价格块中。
    const stockOnly = targetInfo && /^\d+$/.test(String(targetInfo.quantity)) && !targetInfo.price && !targetInfo.subPrice;
    const requiresSkuQuote = Boolean(targetSkuId && (
      multipleSkus ||
      (pricedSkuIds.length && !stockOnly) ||
      hasPriceSku ||
      (skuIds.length && !skuIds.includes(targetSkuId))
    ));
    const canUsePriceBlock = targetSkuId
      ? !requiresSkuQuote || String(priceVO.skuId) === targetSkuId
      : !multipleSkus || !hasPriceSku;
    if (!pagePrice && canUsePriceBlock) {
      const { amount: p1, title: mainTitle } = taobaoQuote(priceVO.price, priceVO);
      const { amount: p2, title: subTitle } = taobaoQuote(priceVO.subPrice, priceVO.finalPrice);
      if (p1 > 0 && p2 > 0) {
        pagePrice = Math.max(p1, p2);
        finalPrice = Math.min(p1, p2);
      } else if (p1 > 0 || p2 > 0) {
        pagePrice = p1 || p2;
        finalPrice = p1 || p2;
      }
      subsidyLabel = subsidyTitle(finalPrice === p2 ? subTitle : mainTitle);
      couponPrice = couponQuote(subTitle, p2) || couponQuote(mainTitle, p1);
    }

    return {
      requiresSkuQuote,
      sharedQuote: Boolean(shared),
      requiresSelection: !targetSkuId && multipleSkus && !pagePrice,
      subsidyLabel,
      inStock: targetInfo?.quantity === 0 || targetInfo?.quantity === '0' ? false : undefined,
      title: title || undefined,
      imageUrl: imageUrl || undefined,
      shopName: shopName || undefined,
      spec: spec || undefined,
      pagePrice: pagePrice || undefined,
      finalPrice: finalPrice || undefined,
      couponPrice,
      rawText: JSON.stringify(targetInfo ?? priceVO).slice(0, 12000),
    };
  } catch {
    return null;
  }
}

const taobaoCollectionMessages = {
  TAOBAO_VERIFICATION_REQUIRED: '淘宝商品页要求进行人机验证，暂时无法读取价格。账号已登录时也可能触发商品页验证。',
  TAOBAO_SESSION_EXPIRED: '淘宝商品接口提示登录已过期，请重新扫码登录后重试。',
  TAOBAO_LOGIN_REQUIRED: '淘宝商品页跳转到了登录页面，请重新扫码登录后重试。',
  TAOBAO_PRICE_UNAVAILABLE: '淘宝商品页没有返回可识别的价格，请确认该规格在售后重试。',
  TAOBAO_SKU_REQUIRED: '该商品有多个规格，请在商品页选好规格后重新复制链接。',
  TAOBAO_BROWSER_ERROR: '服务端浏览器未能完成淘宝商品采集，请稍后重试。',
} as const;
type TaobaoCollectionCode = keyof typeof taobaoCollectionMessages;

function isTaobaoLoginPage(url: string): boolean {
  const host = new URL(url).hostname;
  return host === 'login.taobao.com' || host === 'login.m.taobao.com';
}

function matchesTaobaoSelection(url: string, identity: ProductIdentity): boolean {
  if (!isRequestedTaobaoPage(url, identity)) return false;
  const params = new URL(url).searchParams;
  return !identity.skuId || (params.get('skuId') ?? params.get('sku_id')) === identity.skuId;
}

export interface TaobaoCollectionOptions {
  access?: ReturnType<typeof verificationAccess>;
  resume?: TaobaoVerification;
}

export async function scrapeTaobaoProduct(
  identity: ProductIdentity, signal: AbortSignal, { access, resume }: TaobaoCollectionOptions,
): Promise<CollectedProduct> {
  const collectionId = randomUUID();
  const startedAt = Date.now();
  const collectionError = (code: TaobaoCollectionCode) => {
    productLogger.warn(JSON.stringify({
      event: 'taobao_product_collection_failed',
      collectionId,
      code,
      itemId: identity.id,
      skuId: identity.skuId,
      elapsedMs: Date.now() - startedAt,
    }));
    return new BadRequestException({ message: taobaoCollectionMessages[code], code });
  };
  const isTmall = Boolean(identity.isTmall || identity.canonicalUrl.includes('tmall.com'));
  const defaultSpec = identity.skuId ? `规格 ${identity.skuId}` : '默认规格';

  let title = identity.hintTitle || '';
  let imageUrl = '';
  let shopName = '';
  let brandName = isTmall ? '天猫 Tmall' : '淘宝 Taobao';
  let spec = '';
  let pagePrice = 0;
  let finalPrice = 0;
  let couponPrice = 0;
  let subsidyLabel: string | null = null;
  let inStock = true;
  let stockText = '在售';
  let combinedRawText = '';
  let redirectedToLogin = false;
  let sessionExpired = false;

  try {
    if (resume) await stopTaobaoVerificationCapture(resume);
    const context = resume ? resume.page.context() : await getTaobaoHeadlessContext();
    signal.throwIfAborted();
    const page = resume?.page ?? await context.newPage();
    const detachTimeout = closeProductPageOnTimeout(page, signal);
    let held = false;
    const mtopPayloads = resume?.responses ?? [];
    let verificationRequired = false;
    const captureResponse = async (res: BrowserResponse) => {
      const url = new URL(res.url());
      if ((url.hostname !== 'h5api.m.taobao.com' && url.hostname !== 'h5api.m.tmall.com') ||
          !/^\/h5\/mtop\.taobao\.(?:pcdetail\.data\.get|detail\.(?:getdetail|data\.get))(?:\/|$)/i.test(url.pathname)) {
        return;
      }
      try {
        const text = await res.text();
        if (text.includes('SUCCESS::')) {
          mtopPayloads.push(text);
          if (mtopPayloads.length > 8) mtopPayloads.shift();
        } else if (text.includes('RGV587_ERROR')) {
          verificationRequired = true;
        } else if (text.includes('FAIL_SYS_SESSION_EXPIRED')) {
          sessionExpired = true;
        }
      } catch {
        // A response can disappear during navigation.
      }
    };
    const stopCapturing = () => { page.off('response', captureResponse); };

    try {
      signal.throwIfAborted();
      if (!resume) {
        page.on('popup', popup => { void popup.close().catch(() => {}); });
        await page.route('**/*', route => {
          const type = route.request().resourceType();
          return (type === 'image' && !access) || type === 'media' || type === 'font' ? route.abort() : route.fallback();
        });
      }
      page.on('response', captureResponse);
      let useCurrentDocument = Boolean(resume && matchesTaobaoSelection(page.url(), identity) &&
        !isTaobaoVerificationTitle(await page.title().catch(() => '')));

      const urlsToTry = new Set([
        identity.canonicalUrl,
        `https://item.taobao.com/item.htm?id=${identity.id}${identity.skuId ? `&skuId=${identity.skuId}` : ''}`,
      ]);

      for (const targetUrl of urlsToTry) {
        if (!useCurrentDocument) {
          await page.goto(targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 20000,
          }).catch(() => {});
        }
        useCurrentDocument = false;

        let loginTicksWithoutQuickBtn = 0;
        let quickLoginClicked = false;

        for (let i = 0; i < 24; i++) {
          await page.waitForTimeout(300);
          const pageState = await page.evaluate(() => {
            const priceElements = document.querySelectorAll(
              '[class*="highlightPrice"] [class*="priceText"], [class*="Price--priceText"], .tb-rmb-num, .tm-price',
            );
            return {
              title: document.title,
              priceReady: Array.from(priceElements).some(el => /\d/.test(el.textContent || '')),
            };
          }).catch(() => null);
          const hasChallengePage = isTaobaoVerificationTitle(pageState?.title);
          if (hasChallengePage || verificationRequired) {
            if (hasChallengePage && access) {
              signal.throwIfAborted();
              held = holdTaobaoVerification(access, identity, page, mtopPayloads, stopCapturing);
            }
            throw collectionError('TAOBAO_VERIFICATION_REQUIRED');
          }
          if (mtopPayloads.length > 0) {
            redirectedToLogin = false;
            sessionExpired = false;
            break;
          }

          if (isTaobaoLoginPage(page.url())) {
            redirectedToLogin = true;
            if (quickLoginClicked) continue;
            const loginState = await page
              .evaluate(() => {
                const btn = document.querySelector(
                  '.has-login button, .has-login .fm-button',
                ) as HTMLButtonElement | null;
                if (btn && (btn.textContent || '').includes('登录')) {
                  btn.click();
                  return 'clicked_has_login';
                }
                const hasHasLoginBox = Boolean(document.querySelector('.has-login'));
                return hasHasLoginBox ? 'waiting_has_login' : 'need_manual_login';
              })
              .catch(() => 'navigating');

            quickLoginClicked = loginState === 'clicked_has_login';
            if (loginState === 'need_manual_login') {
              loginTicksWithoutQuickBtn++;
              if (loginTicksWithoutQuickBtn >= 6) {
                break;
              }
            }
            continue;
          }

          if (pageState?.priceReady) {
            redirectedToLogin = false;
            sessionExpired = false;
            await page.waitForTimeout(450);
            break;
          }
        }

        if (verificationRequired) throw collectionError('TAOBAO_VERIFICATION_REQUIRED');
        if ((!isTaobaoLoginPage(page.url()) && !redirectedToLogin && !sessionExpired) || mtopPayloads.length > 0) {
          break;
        }
      }

      // 先看所有响应，避免后到的商品通用价覆盖指定规格的报价。
      const details = mtopPayloads.map(raw => parseTaobaoMtopJson(raw, identity));
      if (details.some(detail => detail?.requiresSelection)) throw collectionError('TAOBAO_SKU_REQUIRED');
      const requiresSkuQuote = details.some(detail => detail?.requiresSkuQuote);
      const usingSharedQuote = details.some(detail => detail?.sharedQuote);
      const canUsePage = matchesTaobaoSelection(page.url(), identity);
      for (const parsed of details) {
        if (parsed) {
          // 目标规格的库存和报价可能分别来自两次响应。
          if (parsed.inStock === false && (canUsePage || parsed.requiresSkuQuote)) {
            inStock = false;
            stockText = '无货';
          }
          if (!parsed.requiresSkuQuote && (requiresSkuQuote || !canUsePage)) continue;
          if (usingSharedQuote && !parsed.sharedQuote) continue;
          if (parsed.requiresSkuQuote && !parsed.pagePrice) continue;
          if (parsed.title && !title) title = parsed.title;
          if (parsed.imageUrl && !imageUrl) imageUrl = parsed.imageUrl;
          if (parsed.shopName && !shopName) shopName = parsed.shopName;
          if (parsed.spec && !spec) spec = parsed.spec;
          if (parsed.pagePrice && parsed.pagePrice > 0) pagePrice = parsed.pagePrice;
          if (parsed.finalPrice && parsed.finalPrice > 0) {
            finalPrice = parsed.finalPrice;
            couponPrice = parsed.couponPrice ?? 0;
            subsidyLabel = parsed.subsidyLabel ?? null;
          }
          if (parsed.rawText) combinedRawText += `\n${parsed.rawText}`;
        }
      }

      // 2. 从渲染后的 DOM 提取标题、主图、店铺名、已选 SKU 规格与价格（兼容 2025/2026 淘宝天猫新版 SSR/ICE 详情页）
      if (canUsePage && !usingSharedQuote && !isTaobaoLoginPage(page.url()) && (!requiresSkuQuote || pagePrice > 0)) {
        const domInfo = await page
          .evaluate(() => {
            const clean = (s?: string | null) => (s || '').replace(/\s+/g, ' ').trim();
            const isJumpShell = Boolean(document.getElementById('a-link')) && !document.title;
            if (isJumpShell) {
              return null;
            }

            const h1Text = clean(
              document.querySelector(
                'h1, [class*="mainTitle"], [class*="ItemTitle--mainTitle"], [class*="ItemHeader--mainTitle"]',
              )?.textContent,
            );
            const docTitle = clean(document.title)
              .replace(/-tmall\.com天猫.*$/i, '')
              .replace(/-淘宝网.*$/i, '')
              .trim();

            const shopText = clean(
              document.querySelector(
                '[class*="shopName"], [class*="ShopName"], [class*="ShopHeader--title"], [class*="shop-name"]',
              )?.textContent,
            );

            const selectedSpecs = Array.from(
              document.querySelectorAll(
                '[class*="skuItem"][class*="isSelected"], [class*="valueItem"][class*="isSelected"], [class*="sku"] [aria-checked="true"]',
              ),
            )
              .map(el => clean(el.textContent))
              .filter(s => s && s.length <= 40);

            const galleryImgs = Array.from(
              document.querySelectorAll(
                '[class*="mainPic"] img, [class*="PicGallery"] img, [class*="thumbnails"] img, img',
              ),
            )
              .map(img => (img as HTMLImageElement).src || img.getAttribute('data-src') || '')
              .filter(
                src =>
                  src &&
                  (src.includes('alicdn.com/imgextra') ||
                    src.includes('alicdn.com/bao/uploaded') ||
                    src.includes('gw.alicdn.com/bao/uploaded')) &&
                  !src.includes('tps-48-48') &&
                  !src.includes('tps-236-298') &&
                  !src.includes('avatar'),
              );

            // 限定主商品价区，避免推荐卡片和隐藏节点混入价格、促销和库存。
            const priceContainer = document.querySelector<HTMLElement>(
              '[class*="priceWrap"], [class*="summary-price"], [class*="Price--root"], .tm-fcs-panel, #J_PromoPrice, #J_StrPrice',
            ) ?? document.querySelector<HTMLElement>(
              '[class*="highlightPrice"], [class*="Price--priceText"], .tm-price-panel, .tb-rmb-num',
            )?.parentElement;
            const texts = (selector: string) => Array.from(priceContainer?.querySelectorAll<HTMLElement>(selector) ?? [])
              .filter(el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
              .map(el => clean(el.innerText))
              .filter(Boolean);
            const priceTexts = texts('[class*="priceText"], .tb-rmb-num, .tm-price');
            const promoTexts = texts('[class*="coupon"], [class*="Coupon"], [class*="promo"], [class*="Promo"], [class*="subsidy"], [class*="SubPrice"]')
              .filter(s => s.length <= 80).slice(0, 15);
            const bodySnippet = clean(priceContainer?.innerText).slice(0, 3500);

            return {
              title: h1Text || docTitle,
              shopName: shopText,
              spec: Array.from(new Set(selectedSpecs)).join(' · '),
              imageUrl: galleryImgs[0] || '',
              priceTexts,
              promoTexts,
              bodySnippet,
            };
          })
          .catch(() => null);

        if (domInfo && matchesTaobaoSelection(page.url(), identity)) {
          if (domInfo.title && !/登录|验证|安全|商品详情页/.test(domInfo.title)) {
            title = domInfo.title;
          }
          if (domInfo.shopName && !shopName) {
            shopName = domInfo.shopName;
          }
          if (domInfo.spec && !spec) {
            spec = domInfo.spec;
          }
          if (domInfo.imageUrl && !imageUrl) {
            imageUrl = normalizeImageUrl(domInfo.imageUrl);
          }

          const offer = domInfo.bodySnippet.match(taobaoOffer);
          const offerPrice = parseCleanNumericPrice(offer?.[2]);
          if (!pagePrice) {
            // 区间两端、定金和尾款可能分置于多个数字节点，不能将较小值当作成交价。
            const bounds = [...domInfo.bodySnippet.matchAll(priceRange)].flatMap(match => match.slice(1).map(parseCleanNumericPrice));
            const split = paymentPart.test(domInfo.bodySnippet);
            const candidates = [...new Set(domInfo.priceTexts.map(parseCleanNumericPrice).filter(n => n > 0))];
            const amounts = split || candidates.some(n => bounds.includes(n)) ? [] : candidates;
            const reference = parseCleanNumericPrice(domInfo.bodySnippet.match(taobaoReference)?.[1]);
            if (offerPrice && !bounds.includes(offerPrice)) {
              finalPrice = offerPrice;
              pagePrice = Math.max(offerPrice, reference || (amounts.length <= 2 ? Math.max(0, ...amounts) : 0));
            } else if (amounts.length === 1 || amounts.length === 2) {
              pagePrice = Math.max(...amounts);
              finalPrice = Math.min(...amounts);
            } else if (!amounts.length) {
              const selling = domInfo.bodySnippet.match(taobaoCurrency);
              const amount = parseCleanNumericPrice(selling?.[2]);
              if (amount && !bounds.includes(amount) && (!split || selling?.[1])) {
                pagePrice = amount;
                finalPrice = amount;
              }
            }
          }
          if (offerPrice && offerPrice === finalPrice) {
            subsidyLabel ??= subsidyTitle(offer?.[1]);
            couponPrice ||= couponQuote(offer?.[1], offerPrice);
          }

          combinedRawText += `\n${domInfo.promoTexts.join(' ')}\n${domInfo.bodySnippet}`;

          if (/下架|已售罄|无货|此商品已下架/.test(domInfo.bodySnippet)) {
            inStock = false;
            stockText = '无货 / 下架';
          }
        } else if (!domInfo) {
          redirectedToLogin = true;
        }
      }
    } finally {
      detachTimeout();
      if (!held) {
        stopCapturing();
        await page.close().catch(() => {});
      }
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    signal.throwIfAborted();
    if (!pagePrice) throw collectionError('TAOBAO_BROWSER_ERROR');
  }

  if (pagePrice <= 0) {
    if (sessionExpired) throw collectionError('TAOBAO_SESSION_EXPIRED');
    if (redirectedToLogin) throw collectionError('TAOBAO_LOGIN_REQUIRED');
    throw collectionError('TAOBAO_PRICE_UNAVAILABLE');
  }

  const finalTitle = title || identity.hintTitle || `${isTmall ? '天猫' : '淘宝'}商品 #${identity.id}`;
  const finalSpec = spec || defaultSpec;

  const promo = evaluateCouponsAndSubsidy({
    pagePrice,
    htmlText: combinedRawText,
    observedFinalPrice: finalPrice || undefined,
    observedCouponPrice: couponPrice,
    observedSubsidyLabel: subsidyLabel,
    hasExplicitSubsidyPrice: Boolean(subsidyLabel),
  });

  return {
    title: finalTitle,
    imageUrl,
    shopName,
    brandName,
    spec: finalSpec,
    category: '',
    inStock,
    stockText,
    pagePrice,
    ...promo,
  };
}
