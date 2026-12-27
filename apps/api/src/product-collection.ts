import { Logger } from '@nestjs/common';
import type { Page } from 'playwright';

export interface CollectedProduct {
  title: string;
  imageUrl: string;
  shopName: string;
  brandName: string;
  spec: string;
  category: string;
  inStock: boolean;
  stockText: string;
  pagePrice: number;
  couponPrice: number | null;
  subsidyPrice: number | null;
  finalPrice: number | null;
  coupons: string[];
  couponDiscount: number;
  hasSubsidy: boolean;
  subsidyLabel: string | null;
  subsidyDiscount: number;
}

export const productLogger = new Logger('ProductCollection');

export function closeProductPageOnTimeout(page: Page, signal: AbortSignal): () => void {
  const close = () => { void page.close().catch(() => {}); };
  signal.addEventListener('abort', close, { once: true });
  return () => signal.removeEventListener('abort', close);
}

// 金额只有一个捕获组。拒绝掩码、价格区间、百分比及被截断的千分位或小数。
export const priceAmount = String.raw`((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2}0*)?)(?![\d.,?？*…\uE000-\uF8FF]|\s*(?:[%％]|折(?!后价)|(?:元\s*)?(?:起|[／/]\s*期|[-~～—–至]\s*[¥￥]?\s*\d)))`;
const priceLabel = String.raw`(?:[\p{Script=Han}A-Za-z]*价(?:格)?)`;
const singlePrice = new RegExp(String.raw`^(?:${priceLabel}\s*[:：]?\s*)?[¥￥]?\s*${priceAmount}\s*元?\s*${priceLabel}?$`, 'u');

export function parseCleanNumericPrice(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Number(raw.toFixed(2)) : 0;
  }
  if (!raw || typeof raw !== 'string') return 0;
  const match = raw.trim().match(singlePrice);
  if (!match?.[1]) return 0;
  const val = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(val) && val > 0 ? Number(val.toFixed(2)) : 0;
}

const subsidyCut = new RegExp(String.raw`(?:国家补贴|政府补贴|国补)[^\n¥￥\d]{0,20}(?:领后减|立减|补贴)\s*[¥￥]?\s*${priceAmount}`);

export function readSubsidyDiscount(text: string): number {
  return parseCleanNumericPrice(text.match(subsidyCut)?.[1]);
}

export function normalizeImageUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return `https://img14.360buyimg.com/n1/${trimmed.replace(/^\/+/, '')}`;
}

const fullCut = new RegExp(String.raw`满\s*${priceAmount}\s*元?\s*减\s*${priceAmount}`, 'g');
const directCut = new RegExp(String.raw`(?:官方立减|单品立减|领券减|券后减)\s*[¥￥]?\s*${priceAmount}`, 'g');

export function evaluateCouponsAndSubsidy(params: {
  pagePrice: number;
  htmlText: string;
  observedFinalPrice?: number;
  observedCouponPrice?: number;
  observedSubsidyDiscount?: number;
  observedSubsidyLabel?: string | null;
  observedCoupons?: string[];
  hasExplicitSubsidyPrice?: boolean;
}) {
  const {
    pagePrice, htmlText, observedFinalPrice = 0, observedCouponPrice = 0,
    observedSubsidyDiscount = 0, observedSubsidyLabel, observedCoupons = [], hasExplicitSubsidyPrice,
  } = params;
  const coupons = new Set(observedCoupons);
  // 促销文案只用于展示。即使金额达到门槛，也不能据此推断当前账号已领券或可叠加。
  const promoText = htmlText.replace(/[^\n。；;]+/g, line =>
    /白条|分期|以旧换新|换新补贴|银行卡|支付立减|满\s*[2-9]\s*件/.test(line) ? ' ' : line);
  for (const match of promoText.matchAll(fullCut)) {
    const threshold = parseCleanNumericPrice(match[1]);
    const discount = parseCleanNumericPrice(match[2]);
    if (discount > 0 && discount < threshold && pagePrice >= threshold) {
      coupons.add(`满${threshold}减${discount}`);
    }
  }
  for (const match of promoText.matchAll(directCut)) {
    const discount = parseCleanNumericPrice(match[1]);
    if (discount > 0 && discount < pagePrice * 0.6 && Math.abs(discount - observedSubsidyDiscount) > 0.05) {
      coupons.add(`立减 ¥${discount}`);
    }
  }

  const finalPrice = observedFinalPrice || observedCouponPrice || pagePrice;
  const hasSubsidy = Boolean(hasExplicitSubsidyPrice && observedFinalPrice > 0);
  const cut = hasSubsidy ? observedSubsidyDiscount || readSubsidyDiscount(promoText) : 0;
  // 普通到手价可能来自直降或会员权益，只有页面明确标出的券后价才计入。
  const couponPrice = observedCouponPrice > 0 && observedCouponPrice >= finalPrice && observedCouponPrice <= pagePrice
    ? observedCouponPrice : null;
  const couponDiscount = couponPrice === null ? 0 : Number((pagePrice - couponPrice).toFixed(2));
  return {
    coupons: [...coupons],
    couponDiscount,
    couponPrice,
    hasSubsidy,
    subsidyLabel: hasSubsidy ? observedSubsidyLabel || '国补领后价' : null,
    subsidyDiscount: cut > 0 && cut < pagePrice ? cut : 0,
    subsidyPrice: hasSubsidy ? finalPrice : null,
    finalPrice,
  };
}
