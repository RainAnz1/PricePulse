import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  GatewayTimeoutException,
  Get,
  Header,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Request } from 'express';
import { notifyDelistToFeishu, notifyPriceDropToFeishu } from './feishu';
import type { FeishuResult } from './feishu';
import { isJdVerificationTitle, scrapeJdProduct } from './jd-product';
import { productLogger } from './product-collection';
import type { CollectedProduct } from './product-collection';
import { parseProductUrl, ProductIdentity, resolveAndParseProductUrl } from './product-url';
import type { RemotePointerInput } from './remote-browser-controls';
import { getDataRoot, writeLocalJson } from './local-data';
import { validateOrigin } from './request-origin';
import { planWatchlistImport } from './watchlist-import';
import { scrapeTaobaoProduct } from './taobao-product';
import type { TaobaoCollectionOptions } from './taobao-product';
import {
  checkTaobaoVerificationPage, closeTaobaoVerification, detachTaobaoVerification, getTaobaoVerificationScreenshot, isRequestedTaobaoPage,
  ownedTaobaoVerification, requireTaobaoVerification, verificationAccess, verificationBrowser,
} from './taobao-verification';

export interface PriceHistoryPoint {
  timestamp: string;
  pagePrice: number;
  couponPrice: number | null;
  subsidyPrice: number | null;
  finalPrice: number | null;
  inStock: boolean;
  stockText?: string;
  intervalHours?: number;
  note?: string;
}

export interface MonitoredProduct extends CollectedProduct {
  key: string;
  platform: 'jd' | 'taobao';
  platformLabel: string;
  id: string;
  skuId: string | null;
  canonicalUrl: string;
  allTimeLow: number | null;
  allTimeLowAt: string | null;
  allTimeHigh: number | null;
  initialPrice: number | null;
  previousFinalPrice: number | null;
  lastDropAmount: number;
  targetPrice?: number;
  targetReached?: boolean;
  targetVersion?: string;
  targetRetryVersion?: string;
  intervalHours?: number;
  onlyNewLow?: boolean;
  firstCheckAt?: string;
  pausedAt?: string;
  monitoringVersion?: string;
  awaitingRefresh?: boolean;
  historySource: 'fetched_or_realtime' | 'realtime' | 'observed';
  priceHistory: PriceHistoryPoint[];
  createdAt: string;
  updatedAt: string;
  lastAutomaticCollectionAt?: string;
  lastCollectionError?: string;
}

let monitorInterval: NodeJS.Timeout | null = null;
let idleSchedule: { revision: string; dueAt: number } | undefined;
const hour = 60 * 60 * 1000;
const allowedIntervals = [1, 3, 6, 12, 24];
const monitorTick = 60 * 1000;
const firstJdRetryDelay = 15 * 60 * 1000;
const priceHistoryLimit = 32 * 24;

function firstCheckTime(product: MonitoredProduct) {
  if (product.priceHistory.length) return 0;
  if (product.firstCheckAt) return Date.parse(product.firstCheckAt) || 0;
  // 空历史的旧京东记录均来自首次添加时的访问限制。
  return product.platform === 'jd' ? Date.parse(product.createdAt) + firstJdRetryDelay : 0;
}

function waitingForJdPriceMessage(product: MonitoredProduct) {
  const minutes = Math.ceil((firstCheckTime(product) - Date.now()) / 60000);
  const delay = minutes > 0 ? `，约 ${minutes} 分钟后可重试` : '';
  return `京东暂时限制访问，链接已保存，等待巡检采集价格${delay}。`;
}

function collectionMessage({ product, isNew, pushNotice }: ProductScrapeResult, withTitle = false): string {
  if (product.pausedAt) return '该规格已在关注列表中，当前已暂停。如需继续采集，请恢复监控。';
  if (!product.priceHistory.length) return waitingForJdPriceMessage(product);
  const action = isNew ? '已加入监控' : withTitle ? `已刷新「${product.title.slice(0, 24)}${product.title.length > 24 ? '…' : ''}」` : '已刷新价格';
  const parts = [action];
  if (!product.inStock) {
    parts.push(product.stockText || '无货', `当时标价 ¥${product.pagePrice.toFixed(2)}`);
  } else {
    parts.push(`页面标价 ¥${product.pagePrice.toFixed(2)}`);
    if (product.couponPrice != null && product.couponPrice !== product.finalPrice) {
      parts.push(`券后 ¥${product.couponPrice.toFixed(2)}`);
    }
    const label = product.hasSubsidy ? '国补后到手' : product.couponPrice === product.finalPrice ? '券后到手' : '预估到手';
    parts.push(product.finalPrice === null ? '暂未采到到手价' : `${label} ¥${product.finalPrice.toFixed(2)}`);
  }
  return parts.join(' · ') + (pushNotice ? '。' + pushNotice : '');
}

function getProductsStorePath(): string {
  return join(getDataRoot(), 'PriceDrop', 'data', 'products.json');
}

function getProductsRevision(): string {
  try {
    const file = statSync(getProductsStorePath(), { bigint: true, throwIfNoEntry: false });
    return file ? `${file.mtimeNs}-${file.size}-${file.ino}` : 'empty';
  } catch {
    throw new ServiceUnavailableException('无法读取商品数据，请检查 products.json 所在目录的权限');
  }
}

const simulatedPriceNotes = new Set(['历史参考价', '近期日常价', '每日历史巡检', '促销调价记录', '国补生效巡检']);

function dropAmount(previous: number | null, current: number | null, inStock: boolean): number {
  return inStock && previous != null && current != null && current < previous
    ? Number((previous - current).toFixed(2)) : 0;
}

function normalizePriceHistory(product: MonitoredProduct): MonitoredProduct {
  const oldHistory = Array.isArray(product.priceHistory) ? product.priceHistory : [];
  const priceHistory = oldHistory.filter(point =>
    point && (point.finalPrice == null || (Number.isFinite(point.finalPrice) && point.finalPrice > 0)) &&
    Number.isFinite(point.pagePrice) && point.pagePrice > 0 &&
    Number.isFinite(Date.parse(point.timestamp)) &&
    !simulatedPriceNotes.has(point.note ?? '') && !/^降价触发 \(-¥\d+\)$/.test(point.note ?? ''),
  ).map(point => {
    // Keep a valid reference-only observation even when an older file omitted finalPrice.
    const legacyJdReference = product.platform === 'jd' && product.historySource !== 'observed' &&
      point.finalPrice === point.pagePrice && !point.couponPrice && !point.subsidyPrice;
    if (point.finalPrice === undefined || legacyJdReference) {
      return { ...point, finalPrice: null };
    }
    return point;
  });
  const sameHistory = priceHistory.length === oldHistory.length && priceHistory.every((point, i) => point === oldHistory[i]);
  const observed = product.historySource === 'observed' ||
    (product.platform !== 'jd' && product.historySource === 'realtime');
  const quoted = priceHistory.filter((point): point is PriceHistoryPoint & { finalPrice: number } =>
    point.inStock && point.finalPrice !== null);
  const lowPoint = quoted.reduce<(typeof quoted)[number] | undefined>(
    (low, point) => !low || point.finalPrice < low.finalPrice ? point : low,
    undefined,
  );
  const latest = priceHistory.at(-1);
  const previous = quoted.at(latest?.inStock && latest.finalPrice !== null ? -2 : -1);
  // 修正旧版本把无货报价计为最低价的情况。已滑出记录窗口的真实低价沿用原值。
  const keepLow = observed && product.allTimeLow != null && (!lowPoint || product.allTimeLow <= lowPoint.finalPrice) &&
    !oldHistory.some(point => point?.finalPrice === product.allTimeLow &&
      (!product.allTimeLowAt || point.timestamp === product.allTimeLowAt));
  const allTimeLow = keepLow ? product.allTimeLow : lowPoint?.finalPrice ?? null;
  const allTimeLowAt = keepLow ? product.allTimeLowAt : lowPoint?.timestamp ?? null;
  const truncated = observed && priceHistory.length > 0 &&
    priceHistory[0].note !== '首次添加采集' && priceHistory[0].timestamp !== product.createdAt;
  const initialPrice = (truncated ? product.initialPrice : null) ?? quoted[0]?.finalPrice ?? null;
  // A retained out-of-stock point with the same price cannot disprove an earlier valid quote.
  const keepPrevious = truncated && sameHistory && !previous;
  const previousFinalPrice = previous?.finalPrice ?? (keepPrevious ? product.previousFinalPrice ?? null : null);
  const lastDropAmount = dropAmount(previousFinalPrice, latest?.finalPrice ?? null, Boolean(latest?.inStock));
  if (sameHistory && observed) {
    if (product.historySource === 'observed' && product.lastDropAmount === lastDropAmount &&
        product.previousFinalPrice === previousFinalPrice && product.initialPrice === initialPrice &&
        product.allTimeLow === allTimeLow && product.allTimeLowAt === allTimeLowAt) return product;
    return { ...product, historySource: 'observed', allTimeLow, allTimeLowAt, initialPrice, previousFinalPrice, lastDropAmount };
  }
  return {
    ...product,
    inStock: latest?.inStock ?? false,
    pagePrice: latest?.pagePrice ?? 0,
    couponPrice: latest?.couponPrice ?? null,
    subsidyPrice: latest?.subsidyPrice ?? null,
    finalPrice: latest?.finalPrice ?? null,
    allTimeLow,
    allTimeLowAt,
    allTimeHigh: priceHistory.length ? Math.max(...priceHistory.map(point => point.pagePrice)) : null,
    initialPrice,
    previousFinalPrice,
    lastDropAmount,
    historySource: 'observed',
    priceHistory,
    updatedAt: latest?.timestamp ?? product.updatedAt,
  };
}

// Keep the original only for snapshots that actually need migration. Listing and
// import previews never rewrite the data file. Mutations save the same array.
const migrationSources = new WeakMap<MonitoredProduct[], Buffer>();

export function loadMonitoredProducts(): MonitoredProduct[] {
  const filePath = getProductsStorePath();
  let parsed: MonitoredProduct[];
  let raw: Buffer;
  try {
    raw = readFileSync(filePath);
    parsed = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as MonitoredProduct[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new ServiceUnavailableException('无法读取商品数据，请检查 products.json 内容和文件权限');
  }
  if (!Array.isArray(parsed) || parsed.some(product =>
    typeof product?.key !== 'string' || !product.key || !Array.isArray(product.priceHistory)
  )) {
    throw new ServiceUnavailableException('商品数据格式异常，请检查 products.json 或从备份恢复');
  }

  const products = parsed.map(normalizePriceHistory);
  if (products.some((product, index) => product !== parsed[index])) {
    migrationSources.set(products, raw);
  }
  return products;
}

function backUpProductHistory(filePath: string, original: Buffer) {
  try {
    const backup = join(getDataRoot(), 'PriceDrop', 'data', `products.before-upgrade-${getProductsRevision()}.json`);
    if (!readFileSync(filePath).equals(original)) {
      throw new ConflictException('商品数据已在其他位置变更，请重新同步列表');
    }
    try {
      writeFileSync(backup, original, { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      // A previous attempt may have saved the backup but failed to replace products.json.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !readFileSync(backup).equals(original)) throw error;
    }
  } catch (error) {
    if (error instanceof ConflictException) throw error;
    throw new ServiceUnavailableException('无法备份升级前的商品记录，已停止写入。请检查数据目录权限和可用空间');
  }
}

function findProduct(products: MonitoredProduct[], id: string): MonitoredProduct | undefined {
  const matches = products.filter(product => product.key === id || product.id === id);
  if (matches.length > 1) throw new ConflictException(id.includes(':')
    ? '该规格存在重复监控记录，请检查 products.json' : '该商品 ID 对应多个监控项，请指定平台和规格');
  return matches[0];
}

function requireProduct(products: MonitoredProduct[], id: string, expectedCreatedAt?: string): MonitoredProduct {
  const product = findProduct(products, id);
  if (!product) throw new NotFoundException('未找到该监控商品');
  if (expectedCreatedAt !== undefined && expectedCreatedAt !== product.createdAt) {
    throw new ConflictException('该规格已被重新添加，请核对最新记录后再操作');
  }
  return product;
}

// Keep only the changed keys, never a second copy of price histories. A restart, an
// external edit or a bulk migration breaks the chain and forces a complete response.
const recentChanges: { before: string; key: string }[] = [];
let latestRevision: string | undefined;

export function saveMonitoredProducts(products: MonitoredProduct[], changedKey?: string): MonitoredProduct[] {
  const filePath = getProductsStorePath();
  const original = migrationSources.get(products);
  if (original) backUpProductHistory(filePath, original);
  const before = changedKey && !original ? getProductsRevision() : undefined;
  writeLocalJson(filePath, products, { compact: true });
  migrationSources.delete(products);
  idleSchedule = undefined;
  if (before === undefined || before !== latestRevision) recentChanges.length = 0;
  latestRevision = undefined;
  if (before && changedKey) {
    try {
      latestRevision = getProductsRevision();
      recentChanges.push({ before, key: changedKey });
      if (recentChanges.length > 64) recentChanges.shift();
    } catch {
      // The data is already on disk. Losing the change list only affects transfer size.
      recentChanges.length = 0;
    }
  }
  return products;
}

function errorWithVerificationWindow(error: unknown, access?: TaobaoCollectionOptions['access']) {
  if (ownedTaobaoVerification(access) && error instanceof BadRequestException) {
    const response = error.getResponse() as { code?: string };
    if (response.code === 'TAOBAO_VERIFICATION_REQUIRED') {
      return new BadRequestException({ ...response, verificationAvailable: true });
    }
  }
  return error;
}

interface ProductScrapeResult {
  product: MonitoredProduct;
  isNew: boolean;
  priceDropped: boolean;
  feishuPushed: boolean;
  pushNotice?: string;
}

interface ProductScrapeRequest {
  key: string;
  identity: ProductIdentity;
  response: Promise<ProductScrapeResult>;
}

type ProductCollectionOptions = TaobaoCollectionOptions & {
  automatic?: boolean;
  waitForSlot?: boolean;
  saveOnJdRateLimit?: boolean;
};

let activeScrape: (ProductScrapeRequest & { finished: Promise<void> }) | undefined;
let pendingScrape: ProductScrapeRequest | undefined;

// A verification page may outlive its queue slot. Keep its original observation and
// monitoring session so an old page cannot undo a later refresh or pause/resume.
type CollectionTarget = Pick<MonitoredProduct, 'createdAt' | 'monitoringVersion' | 'updatedAt'>;
const collectionTargets = new WeakMap<ProductIdentity, CollectionTarget>();

function trackCollection(identity: ProductIdentity, { createdAt, monitoringVersion, updatedAt }: CollectionTarget) {
  collectionTargets.set(identity, { createdAt, monitoringVersion, updatedAt });
}

function checkCollectionTarget(identity: ProductIdentity, product?: MonitoredProduct) {
  const original = collectionTargets.get(identity);
  if (original && (!product || product.createdAt !== original.createdAt)) {
    throw new NotFoundException('原监控商品已移除，本次采集未保存');
  }
  if (product?.pausedAt) throw new ConflictException('该规格已暂停监控，本次采集未保存');
  if (product && (!original || product.monitoringVersion !== original.monitoringVersion ||
      product.updatedAt !== original.updatedAt)) {
    throw new ConflictException('该规格已有新记录或曾暂停监控，本次采集未保存，请核对最新记录');
  }
}

function productKey(identity: ProductIdentity): string {
  return `${identity.platform}:${identity.id}:${identity.skuId || 'default'}`;
}

function productCollectionBusy(key: string, reason: 'queue_full' | 'queue_timeout') {
  productLogger.warn(JSON.stringify({
    event: 'product_collection_busy',
    collectionId: randomUUID(),
    key,
    activeKey: activeScrape?.key,
    reason,
  }));
  return new ServiceUnavailableException('前一项商品采集尚未完成，请稍后再试');
}

export async function scrapeAndUpsertProduct(
  rawUrl?: string,
  { waitForSlot = true, access, saveOnJdRateLimit = false, automatic = false }: ProductCollectionOptions = {},
): Promise<ProductScrapeResult> {
  const identity = await resolveAndParseProductUrl(rawUrl);
  const key = productKey(identity);
  const original = findProduct(loadMonitoredProducts(), key);
  // Re-adding the same link should locate a paused item without re-enabling it.
  if (original?.pausedAt) {
    return { product: original, isNew: false, priceDropped: false, feishuPushed: false };
  }
  if (original) trackCollection(identity, original);
  if (identity.platform === 'jd' && original && firstCheckTime(original) > Date.now()) {
    return { product: original, isNew: false, priceDropped: false, feishuPushed: false };
  }

  try {
    return await enqueueProductScrape(identity, key, { access, waitForSlot, automatic });
  } catch (error) {
    if (saveOnJdRateLimit && identity.platform === 'jd' && collectionErrorCode(error) === 'JD_RATE_LIMITED') {
      const products = loadMonitoredProducts();
      const existing = products.find(product => product.key === key);
      // Multiple callers can share the first rate-limited scrape. Only the first saves the link.
      if (!original && existing && !existing.pausedAt && firstCheckTime(existing) > Date.now()) {
        return { product: existing, isNew: false, priceDropped: false, feishuPushed: false };
      }
      checkCollectionTarget(identity, existing);
      if (!existing) {
        const product = pendingProduct(identity, key, firstJdRetryDelay);
        products.unshift(product);
        saveMonitoredProducts(products, key);
        return { product, isNew: true, priceDropped: false, feishuPushed: false };
      }
      if (existing.priceHistory.length === 0) {
        return { product: existing, isNew: false, priceDropped: false, feishuPushed: false };
      }
    }
    throw error;
  }
}

function pendingProduct(identity: ProductIdentity, key: string, delay = 0): MonitoredProduct {
  const created = Date.now();
  const now = new Date(created).toISOString();
  const platformName = identity.platform === 'jd' ? '京东' : identity.isTmall ? '天猫' : '淘宝';
  return {
    key,
    platform: identity.platform,
    platformLabel: identity.platform === 'jd' ? '京东' : '淘宝 / 天猫',
    id: identity.id,
    skuId: identity.skuId,
    canonicalUrl: identity.canonicalUrl,
    title: identity.hintTitle && !isJdVerificationTitle(identity.hintTitle) ? identity.hintTitle : `${platformName}商品 #${identity.id}`,
    imageUrl: '',
    shopName: '店铺待采集',
    brandName: `${platformName}商品`,
    spec: '规格待采集',
    category: '',
    inStock: false,
    stockText: '库存待确认',
    pagePrice: 0,
    couponPrice: null,
    subsidyPrice: null,
    finalPrice: null,
    coupons: [],
    couponDiscount: 0,
    hasSubsidy: false,
    subsidyLabel: null,
    subsidyDiscount: 0,
    allTimeLow: null,
    allTimeLowAt: null,
    allTimeHigh: null,
    initialPrice: null,
    previousFinalPrice: null,
    lastDropAmount: 0,
    historySource: 'observed',
    priceHistory: [],
    firstCheckAt: new Date(created + delay).toISOString(),
    createdAt: now,
    updatedAt: now,
  };
}

function enqueueProductScrape(
  identity: ProductIdentity, key: string, { access, waitForSlot, automatic }: ProductCollectionOptions,
): Promise<ProductScrapeResult> {
  for (const request of [activeScrape, pendingScrape]) {
    if (request?.key !== key) continue;
    const queued = collectionTargets.get(request.identity);
    const current = collectionTargets.get(identity);
    if (queued?.createdAt === current?.createdAt && queued?.monitoringVersion === current?.monitoringVersion) {
      return request.response;
    }
  }
  if (!activeScrape && !pendingScrape) return startProductScrape(identity, key, { access, automatic });
  if (!waitForSlot) throw new ServiceUnavailableException('服务端正在采集另一个商品');
  if (!activeScrape || pendingScrape) throw productCollectionBusy(key, 'queue_full');

  let waitTimer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    waitTimer = setTimeout(() => reject(productCollectionBusy(key, 'queue_timeout')), 8000);
    waitTimer.unref();
  });
  const response = Promise.race([activeScrape.finished, deadline])
    .then(() => {
      clearTimeout(waitTimer);
      pendingScrape = undefined;
      checkCollectionTarget(identity, findProduct(loadMonitoredProducts(), key));
      return startProductScrape(identity, key, { access, automatic });
    })
    .finally(() => {
      clearTimeout(waitTimer);
      if (pendingScrape?.response === response) pendingScrape = undefined;
    });
  pendingScrape = { key, identity, response };
  return response;
}

function startProductScrape(
  identity: ProductIdentity, key: string, options: ProductCollectionOptions,
  initialProducts?: MonitoredProduct[],
): Promise<ProductScrapeResult> {
  if (options.automatic) {
    // The scheduler has already read this snapshot and has not yielded to other requests yet.
    const products = initialProducts ?? loadMonitoredProducts();
    const target = requireProduct(products, key);
    checkCollectionTarget(identity, target);
    target.lastAutomaticCollectionAt = new Date().toISOString();
    saveMonitoredProducts(products, key);
  }
  const signal = AbortSignal.timeout(45000);
  const stopDeadline = () => signal.removeEventListener('abort', onTimeout);
  function releaseSlot() {
    stopDeadline();
    if (activeScrape?.response === response) activeScrape = undefined;
  }
  let onTimeout: () => void;
  const timeout = new Promise<never>((_, reject) => {
    onTimeout = () => reject(new GatewayTimeoutException('商品详情采集超时，请稍后重试'));
    signal.addEventListener('abort', onTimeout, { once: true });
  });
  const work = scrapeAndSaveProduct(identity, key, signal, options, stopDeadline);
  const response = Promise.race([work, timeout]);
  // Keep the browser slot occupied until the timed-out page has closed.
  const finished = work.then(releaseSlot, releaseSlot);
  activeScrape = { key, identity, response, finished };
  return response;
}

function collectionErrorCode(error: unknown) {
  const response = error instanceof BadRequestException ? error.getResponse() : null;
  return response && typeof response === 'object' && 'code' in response ? response.code : null;
}

function automaticCollectionError(error: unknown): string {
  switch (collectionErrorCode(error)) {
    case 'JD_RATE_LIMITED': return '京东暂时限制了访问频率';
    case 'JD_PRICE_ACCESS_DENIED': return '京东暂未允许读取价格';
    case 'JD_VERIFICATION_REQUIRED': return '京东商品页需要安全验证';
    case 'TAOBAO_VERIFICATION_REQUIRED': return '淘宝商品页需要验证，请手动刷新价格';
    case 'TAOBAO_SKU_REQUIRED': return '商品有多个规格，请在淘宝选好规格后重新添加链接';
    case 'JD_LOGIN_REQUIRED':
    case 'TAOBAO_LOGIN_REQUIRED':
    case 'TAOBAO_SESSION_EXPIRED': return '请检查平台账号登录状态';
    case 'JD_PRICE_UNAVAILABLE':
    case 'TAOBAO_PRICE_UNAVAILABLE': return '暂未读取到该规格的价格';
    default: return '采集失败，将在下次巡检时重试';
  }
}

async function scrapeAndSaveProduct(
  identity: ProductIdentity, key: string, signal: AbortSignal, options: ProductCollectionOptions,
  onSaved: () => void,
): Promise<ProductScrapeResult> {
  let scraped: CollectedProduct;
  try {
    scraped = identity.platform === 'jd'
      ? await scrapeJdProduct(identity, signal)
      : await scrapeTaobaoProduct(identity, signal, options);
    signal.throwIfAborted();
  } catch (error) {
    const limited = identity.platform === 'jd' && collectionErrorCode(error) === 'JD_RATE_LIMITED';
    if (options.automatic || (limited && collectionTargets.has(identity))) {
      const products = loadMonitoredProducts();
      const target = requireProduct(products, key);
      checkCollectionTarget(identity, target);
      // An imported JD item may be refreshed immediately until JD actually limits the first check.
      const firstLimit = limited && target.firstCheckAt === target.createdAt && !target.priceHistory.length;
      if (firstLimit) target.firstCheckAt = new Date(Date.now() + firstJdRetryDelay).toISOString();
      if (options.automatic) {
        target.lastCollectionError = signal.aborted ? '采集超时，将在下次巡检时重试' : automaticCollectionError(error);
      }
      if (options.automatic || firstLimit) saveMonitoredProducts(products, key);
    }
    throw error;
  }
  const products = loadMonitoredProducts();
  const existingIdx = products.findIndex(p => p.key === key);
  const existing = existingIdx >= 0 ? products[existingIdx] : undefined;
  checkCollectionTarget(identity, existing);
  if (!existing && options.automatic) throw new NotFoundException('未找到该监控商品');
  const existingJd = identity.platform === 'jd' ? existing : null;
  const previousShop = existing?.shopName;
  const knownShop = previousShop && !['京东自营 / 官方旗舰店', '天猫官方旗舰店', '淘宝店铺', '店铺待采集'].includes(previousShop)
    ? previousShop : '';

  const nowIso = new Date().toISOString();
  const newPoint: PriceHistoryPoint = {
    timestamp: nowIso,
    pagePrice: scraped.pagePrice,
    couponPrice: scraped.couponPrice,
    subsidyPrice: scraped.subsidyPrice,
    finalPrice: scraped.finalPrice,
    inStock: scraped.inStock,
    stockText: scraped.stockText,
    ...(existing?.intervalHours && existing.intervalHours > 1 ? { intervalHours: existing.intervalHours } : {}),
    note: options.automatic ? '自动巡检采集' : existing?.priceHistory.length ? '手动刷新采集' : '首次添加采集',
  };

  // One month at the normal hourly cadence, with room for manual refreshes.
  const priceHistory = [...(existing?.priceHistory ?? []), newPoint].slice(-priceHistoryLimit);
  const finalPrice = newPoint.finalPrice;
  const previousLow = existing?.allTimeLow ?? null;
  const isNewLow = scraped.inStock && finalPrice !== null && (previousLow === null || finalPrice < previousLow);
  const allTimeLow = isNewLow ? finalPrice : previousLow;
  const allTimeHigh = Math.max(existing?.allTimeHigh ?? 0, newPoint.pagePrice);
  const allTimeLowAt = isNewLow ? nowIso : existing?.allTimeLowAt ?? null;
  const previousFinalPrice = (existing?.inStock === false ? null : existing?.finalPrice) ?? existing?.previousFinalPrice ?? null;
  const lastDropAmount = dropAmount(previousFinalPrice, finalPrice, scraped.inStock);
  const priceDropped = lastDropAmount > 0;
  const targetPrice = existing?.targetPrice;
  // A reference-only observation cannot confirm that the price crossed back above the target.
  const targetReached = targetPrice != null && scraped.inStock &&
    (finalPrice === null ? Boolean(existing?.targetReached) : finalPrice <= targetPrice);
  // Only a fresh, in-stock quote from a scheduled check can consume a retry.
  const pendingRetry = targetReached ? existing?.targetRetryVersion : undefined;
  const retryVersion = options.automatic && finalPrice !== null ? pendingRetry : undefined;
  const notifyDrop = priceDropped && (!existing?.onlyNewLow || (previousLow !== null && isNewLow));
  const shouldAlert = targetPrice == null ? notifyDrop : targetReached && (!existing?.targetReached || retryVersion !== undefined);

  const updatedProduct: MonitoredProduct = {
    ...existing,
    key,
    platform: identity.platform,
    platformLabel: identity.platform === 'jd' ? '京东' : '淘宝 / 天猫',
    id: identity.id,
    skuId: identity.skuId,
    canonicalUrl: identity.canonicalUrl,
    title: existingJd && scraped.title.startsWith('京东商品 #') && !isJdVerificationTitle(existingJd.title)
      ? existingJd.title : scraped.title,
    imageUrl: scraped.imageUrl || existing?.imageUrl || '',
    shopName: scraped.shopName || knownShop || '店铺待确认',
    brandName: scraped.brandName === '京东商品' ? existingJd?.brandName || scraped.brandName : scraped.brandName,
    spec: scraped.spec === '默认规格' && existingJd?.priceHistory.length ? existingJd.spec || scraped.spec : scraped.spec,
    category: scraped.category || existingJd?.category || '',
    inStock: scraped.inStock,
    stockText: scraped.stockText,
    pagePrice: scraped.pagePrice,
    couponPrice: scraped.couponPrice,
    subsidyPrice: scraped.subsidyPrice,
    finalPrice: scraped.finalPrice,
    coupons: scraped.coupons,
    couponDiscount: scraped.couponDiscount,
    hasSubsidy: scraped.hasSubsidy,
    subsidyLabel: scraped.subsidyLabel,
    subsidyDiscount: scraped.subsidyDiscount,
    allTimeLow,
    allTimeLowAt,
    allTimeHigh,
    initialPrice: existing?.initialPrice ?? (scraped.inStock ? finalPrice : null),
    previousFinalPrice,
    lastDropAmount,
    ...(targetPrice != null ? { targetPrice, targetReached } : {}),
    historySource: 'observed',
    priceHistory,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };
  delete updatedProduct.firstCheckAt;
  delete updatedProduct.awaitingRefresh;
  delete updatedProduct.lastCollectionError;
  if (pendingRetry === undefined || retryVersion !== undefined) delete updatedProduct.targetRetryVersion;

  if (existingIdx >= 0) {
    products[existingIdx] = updatedProduct;
  } else {
    products.unshift(updatedProduct);
  }
  saveMonitoredProducts(products, key);
  const savedRevision = latestRevision;
  // Once committed, a slow notification must not report the collection itself as timed out.
  onSaved();

  let delivery: FeishuResult | undefined;
  const spec = updatedProduct.skuId ? `${updatedProduct.spec} · SKU ${updatedProduct.skuId}` : updatedProduct.spec;
  if (existing?.inStock && !updatedProduct.inStock) {
    delivery = await notifyDelistToFeishu({
      spec,
      platform: updatedProduct.platform,
      title: updatedProduct.title,
      url: updatedProduct.canonicalUrl,
      lastPrice: previousFinalPrice ?? existing.pagePrice,
      referenceOnly: previousFinalPrice === null,
      reason: updatedProduct.stockText,
    });
  } else if (shouldAlert && finalPrice !== null && allTimeLow !== null) {
    delivery = await notifyPriceDropToFeishu({
      spec,
      platform: updatedProduct.platform,
      productId: updatedProduct.id,
      title: updatedProduct.title,
      shopName: updatedProduct.shopName,
      url: updatedProduct.canonicalUrl,
      targetPrice,
      previousPrice: previousFinalPrice,
      currentFinalPrice: finalPrice,
      pagePrice: updatedProduct.pagePrice,
      couponPrice: updatedProduct.couponPrice,
      subsidyPrice: updatedProduct.subsidyPrice,
      coupons: updatedProduct.coupons,
      hasSubsidy: updatedProduct.hasSubsidy,
      subsidyLabel: updatedProduct.subsidyLabel,
      allTimeLow,
      isNewAllTimeLow: previousLow !== null && isNewLow,
    }, false, retryVersion);
    if (targetPrice != null && retryVersion === undefined && delivery.status === 'error' &&
        delivery.configVersion !== undefined) {
      rememberRejectedTarget(updatedProduct, delivery.configVersion);
    }
  }

  // A second tab may have edited this item while the notification was in flight.
  const current = delivery && savedRevision !== latestRevision
    ? findProduct(loadMonitoredProducts(), key) : updatedProduct;
  if (!current || current.createdAt !== updatedProduct.createdAt) {
    throw new ConflictException('原监控商品已移除或已重新添加，请同步关注列表');
  }
  return {
    product: current,
    isNew: !existing,
    priceDropped,
    feishuPushed: Boolean(delivery?.ok),
    pushNotice: delivery?.status && !delivery.ok ? delivery.message : undefined,
  };
}

function rememberRejectedTarget(sent: MonitoredProduct, configVersion: string) {
  try {
    // Do not overwrite pauses, edits, or removal while the webhook was in flight.
    const products = loadMonitoredProducts();
    const current = findProduct(products, sent.key);
    if (!current || current.createdAt !== sent.createdAt || current.updatedAt !== sent.updatedAt ||
        current.monitoringVersion !== sent.monitoringVersion || current.targetVersion !== sent.targetVersion ||
        current.pausedAt || current.awaitingRefresh || current.targetPrice !== sent.targetPrice || !current.targetReached) return;
    current.targetRetryVersion = configVersion;
    saveMonitoredProducts(products, current.key);
    sent.targetRetryVersion = configVersion;
  } catch {
    productLogger.warn('价格记录已保存，但未能记录目标价提醒的补发状态');
  }
}

async function collectNextDueProduct() {
  if (activeScrape || pendingScrape) return;
  const now = Date.now();
  const revision = getProductsRevision();
  if (idleSchedule?.revision === revision && now < idleSchedule.dueAt) return;

  const products = loadMonitoredProducts();
  let next: MonitoredProduct | undefined;
  let earliest = Infinity;
  const counts = new Map<string, number>();
  for (const product of products) counts.set(product.key, (counts.get(product.key) ?? 0) + 1);
  if (counts.size !== products.length) productLogger.warn('已跳过重复的监控规格，请检查 products.json');
  for (const product of products) {
    if (product.pausedAt || counts.get(product.key) !== 1) continue;
    const lastAttempt = Date.parse(product.lastAutomaticCollectionAt ?? '') || 0;
    const lastUpdate = Date.parse(product.updatedAt) || Date.parse(product.createdAt) || 0;
    const first = firstCheckTime(product);
    const interval = product.intervalHours && allowedIntervals.includes(product.intervalHours) ? product.intervalHours : 1;
    const dueAt = first > lastAttempt ? first : Math.max(lastAttempt, lastUpdate) + interval * hour;
    if (dueAt < earliest) {
      earliest = dueAt;
      next = product;
    }
  }
  if (!next || earliest > now) {
    idleSchedule = { revision, dueAt: earliest };
    return;
  }
  idleSchedule = undefined;

  // 只解析已保存的标准链接。坏链接也要计为一次尝试，以免每轮都阻塞其他商品。
  let identity: ProductIdentity;
  try {
    identity = parseProductUrl(next.canonicalUrl);
    if (productKey(identity) !== next.key) throw new Error('Mismatched product key');
  } catch {
    next.lastAutomaticCollectionAt = new Date(now).toISOString();
    next.lastCollectionError = '保存的链接无效或与监控规格不符，请检查商品链接';
    saveMonitoredProducts(products, next.key);
    return;
  }
  trackCollection(identity, next);
  await startProductScrape(identity, next.key, { automatic: true }, products);
}

@Controller('products')
export class ProductsController implements OnModuleInit, OnModuleDestroy {
  onModuleInit() {
    if (!monitorInterval) {
      monitorInterval = setInterval(() => collectNextDueProduct().catch(() => {}), monitorTick);
      monitorInterval.unref?.();
    }
  }

  onModuleDestroy() {
    if (monitorInterval) clearInterval(monitorInterval);
    monitorInterval = null;
    idleSchedule = undefined;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Query('since') since?: string, @Query('delta') delta?: string) {
    // Avoid loading and sending every SKU's history on an unchanged dashboard refresh.
    const revision = getProductsRevision();
    if (since === revision) return { revision, unchanged: true };
    const products = loadMonitoredProducts();
    if (delta === '1' && since && latestRevision === revision) {
      const start = recentChanges.findIndex(entry => entry.before === since);
      if (start !== -1) {
        const touched = new Set(recentChanges.slice(start).map(entry => entry.key));
        const order = products.map(product => product.key);
        if (new Set(order).size === order.length) {
          return { revision, order, changed: products.filter(product => touched.has(product.key)) };
        }
      }
    }
    return { revision, products };
  }

  @Get('parse')
  @Header('Cache-Control', 'no-store')
  async parse(@Query('url') input?: string, @Req() req?: Request) {
    if (req) validateOrigin(req);
    return this.formatCollection(await this.collect(input, req, true));
  }

  @Post('parse')
  @Header('Cache-Control', 'no-store')
  async add(@Body() body: { url?: string }, @Req() req: Request) {
    if (typeof body?.url !== 'string') throw new BadRequestException('请粘贴商品链接或分享文案');
    return this.parse(body.url, req);
  }

  @Post('import')
  @Header('Cache-Control', 'no-store')
  importLinks(@Body() body: { text?: string; confirm?: boolean }, @Req() req: Request) {
    validateOrigin(req);
    if (body?.confirm !== undefined && typeof body.confirm !== 'boolean') {
      throw new BadRequestException('请确认导入操作');
    }
    const products = loadMonitoredProducts();
    const rows = planWatchlistImport(body?.text, new Set(products.map(item => item.key)));
    if (body.confirm !== true) return { rows, added: 0 };

    // Recheck the current list on confirmation. No page opens or price requests during import.
    const added = rows.flatMap(row => row.status === 'ready' ? [pendingProduct(row.identity, row.key)] : []);
    if (added.length) {
      products.unshift(...added);
      saveMonitoredProducts(products);
    }
    return { rows, added: added.length };
  }

  private async collect(input?: string, req?: Request, saveOnJdRateLimit = false) {
    const access = verificationAccess(req);
    try {
      return await scrapeAndUpsertProduct(input, { access, saveOnJdRateLimit });
    } catch (error) {
      throw errorWithVerificationWindow(error, access);
    }
  }

  private formatCollection(result: ProductScrapeResult) {
    const { product, isNew, priceDropped, feishuPushed } = result;
    return {
      ...product,
      platform: product.platformLabel,
      isNew,
      priceDropped,
      feishuPushed,
      message: collectionMessage(result),
    };
  }

  @Get('verification/frame')
  @Header('Cache-Control', 'no-store')
  async getVerificationFrame(@Req() req: Request, @Query('after') after?: string) {
    const verification = requireTaobaoVerification(req);
    const page = verification.page;
    if (!await checkTaobaoVerificationPage(verification)) return { state: 'ready' };
    const frame = await getTaobaoVerificationScreenshot(verification, after);
    if (!await checkTaobaoVerificationPage(verification)) return { state: 'ready' };
    if (!frame) return { state: 'unchanged' };
    const url = new URL(page.url());
    return {
      state: 'verify_required',
      url: url.origin + url.pathname,
      ...frame,
      viewport: page.viewportSize() ?? { width: 1280, height: 800 },
      message: frame.screenshot ? undefined : '暂时无法显示实时画面',
    };
  }

  @Post('verification/pointer')
  async verificationPointer(@Req() req: Request, @Body() body: RemotePointerInput) {
    const verification = requireTaobaoVerification(req);
    const page = verification.page;
    if (body?.type === 'down' && !await checkTaobaoVerificationPage(verification)) {
      throw new BadRequestException('商品验证已完成，请点确定继续采集');
    }
    return verificationBrowser.update(page, () => {
      if (!isRequestedTaobaoPage(page.url(), verification.identity)) {
        throw new BadRequestException('验证页面已离开该商品');
      }
      return page;
    }, body);
  }

  @Post('verification/confirm')
  async confirmVerification(@Req() req: Request) {
    const verification = requireTaobaoVerification(req);
    if (await checkTaobaoVerificationPage(verification)) {
      throw new BadRequestException('请先在淘宝画面中完成验证，再点确定');
    }
    const { identity, page, access } = verification;
    if (verificationBrowser.isDragging(page, page)) throw new BadRequestException('请先松开鼠标再确定');
    if (activeScrape || pendingScrape) throw new ServiceUnavailableException({
      message: '另一项商品正在采集，请稍后再点确定', verificationAvailable: true,
    });
    const key = productKey(identity);
    try {
      checkCollectionTarget(identity, findProduct(loadMonitoredProducts(), key));
    } catch (error) {
      await closeTaobaoVerification(verification);
      throw error;
    }
    detachTaobaoVerification(verification);
    try {
      return this.formatCollection(await startProductScrape(identity, key, { access, resume: verification }));
    } catch (error) {
      throw errorWithVerificationWindow(error, access);
    }
  }

  @Post('verification/cancel')
  async cancelVerification(@Req() req: Request) {
    await closeTaobaoVerification(requireTaobaoVerification(req));
    return { ok: true };
  }

  @Post(':id/monitoring')
  setMonitoring(@Param('id') id: string, @Body() body: { paused?: boolean; expectedCreatedAt?: string }, @Req() req: Request) {
    validateOrigin(req);
    if (typeof body?.paused !== 'boolean') throw new BadRequestException('请指定是否暂停监控');
    const products = loadMonitoredProducts();
    const product = requireProduct(products, id, body.expectedCreatedAt);
    if (Boolean(product.pausedAt) !== body.paused) {
      if (body.paused) {
        product.pausedAt = new Date().toISOString();
        product.monitoringVersion = randomUUID();
        delete product.targetRetryVersion;
      } else {
        delete product.pausedAt;
        delete product.lastCollectionError;
        if (product.priceHistory.length) product.awaitingRefresh = true;
      }
      // Preserve the last observation and the original automatic collection interval.
      saveMonitoredProducts(products, product.key);
    }
    return { product };
  }

  @Post(':id/preferences')
  setPreferences(
    @Param('id') id: string,
    @Body() body: {
      intervalHours: number; onlyNewLow: boolean; expectedCreatedAt?: string;
      expectedIntervalHours?: number; expectedOnlyNewLow?: boolean;
    },
    @Req() req: Request,
  ) {
    validateOrigin(req);
    if (!allowedIntervals.includes(body?.intervalHours) || typeof body?.onlyNewLow !== 'boolean') {
      throw new BadRequestException('请选择有效的巡检间隔与提醒方式');
    }
    const products = loadMonitoredProducts();
    const product = requireProduct(products, id, body.expectedCreatedAt);
    const hours = product.intervalHours ?? 1;
    const onlyNewLow = product.onlyNewLow ?? false;
    if (body.intervalHours === hours && body.onlyNewLow === onlyNewLow) return { product };
    if ((body.expectedIntervalHours !== undefined && body.expectedIntervalHours !== hours) ||
        (body.expectedOnlyNewLow !== undefined && body.expectedOnlyNewLow !== onlyNewLow)) {
      throw new ConflictException('巡检设置已在其他页面修改，请核对最新设置后再保存');
    }
    product.intervalHours = body.intervalHours;
    product.onlyNewLow = body.onlyNewLow;
    saveMonitoredProducts(products, product.key);
    return { product };
  }

  @Post(':id/target')
  setTarget(
    @Param('id') id: string,
    @Body() body: { targetPrice?: number | null; expectedCreatedAt?: string; expectedTargetPrice?: number | null },
    @Req() req: Request,
  ) {
    validateOrigin(req);
    const target = body?.targetPrice;
    if (target !== null && (typeof target !== 'number' || !Number.isFinite(target) ||
        target <= 0 || target > 99999999.99 || Number(target.toFixed(2)) !== target)) {
      throw new BadRequestException('目标价须大于 0，最多 8 位整数和 2 位小数');
    }
    const products = loadMonitoredProducts();
    const product = requireProduct(products, id, body.expectedCreatedAt);
    const previous = product.targetPrice ?? null;
    if (previous === target) return { product };
    if (body.expectedTargetPrice !== undefined && body.expectedTargetPrice !== previous) {
      throw new ConflictException('目标价已在其他页面修改，请先核对最新设置');
    }
    delete product.targetRetryVersion;
    if (target === null) {
      delete product.targetPrice;
      delete product.targetReached;
      delete product.targetVersion;
    } else {
      product.targetPrice = target;
      product.targetVersion = randomUUID();
      // Saving a preference should not send a notification for an already visible offer.
      product.targetReached = !product.pausedAt && !product.awaitingRefresh && !product.lastCollectionError && product.inStock &&
        product.finalPrice !== null && product.finalPrice <= target;
    }
    saveMonitoredProducts(products, product.key);
    return { product };
  }

  @Post(':id/refresh')
  async refreshOne(@Param('id') id: string, @Req() req: Request, @Query('expectedCreatedAt') expectedCreatedAt?: string) {
    validateOrigin(req);
    const target = requireProduct(loadMonitoredProducts(), id, expectedCreatedAt);
    if (target.pausedAt) throw new ConflictException('该规格已暂停，请先恢复监控');
    if (productKey(parseProductUrl(target.canonicalUrl)) !== target.key) {
      throw new ConflictException('保存的链接与监控规格不符，请检查商品链接');
    }
    const result = await this.collect(target.canonicalUrl, req);
    return { ...result, message: collectionMessage(result, true) };
  }

  @Delete(':id')
  remove(
    @Param('id') id: string, @Req() req: Request,
    @Query('expectedCreatedAt') expectedCreatedAt?: string, @Query('compact') compact?: string,
  ) {
    validateOrigin(req);
    const products = loadMonitoredProducts();
    const target = requireProduct(products, id, expectedCreatedAt);
    products.splice(products.indexOf(target), 1);
    saveMonitoredProducts(products, target.key);
    if (compact === '1') return { ok: true, removedKey: target.key };
    return { ok: true, products, message: '已移除该监控商品' };
  }
}
