import { useCallback, useEffect, useRef, useState } from 'react';

export type WatchlistFilter = 'all' | 'dropped' | 'unchanged' | 'low' | 'target' | 'paused' | 'failed';
export type ProductAction = 'refresh' | 'remove' | 'target' | 'monitoring' | 'preferences';

interface PriceHistoryPoint {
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

export interface MonitoredProduct {
  key: string;
  platform: 'jd' | 'taobao' | string;
  platformLabel?: string;
  id: string;
  skuId: string | null;
  canonicalUrl: string;
  title: string;
  imageUrl: string;
  shopName: string;
  brandName: string;
  spec: string;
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
  allTimeLow: number | null;
  allTimeLowAt: string | null;
  allTimeHigh: number | null;
  initialPrice: number | null;
  previousFinalPrice: number | null;
  targetPrice?: number;
  targetRetryVersion?: string;
  intervalHours?: number;
  onlyNewLow?: boolean;
  pausedAt?: string;
  awaitingRefresh?: boolean;
  lastCollectionError?: string;
  lastAutomaticCollectionAt?: string;
  priceHistory: PriceHistoryPoint[];
  createdAt: string;
  updatedAt: string;
}

const priceFormatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatPrice = priceFormatter.format;
export const formatSampleTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
}).format;

export function currentOffer(item: MonitoredProduct): number | null {
  return item.inStock && !item.lastCollectionError && !item.pausedAt && !item.awaitingRefresh ? item.finalPrice : null;
}

export function priceChange(item: MonitoredProduct): number | null {
  const price = currentOffer(item);
  return price == null || item.previousFinalPrice == null
    ? null : Number((price - item.previousFinalPrice).toFixed(2));
}

export function isAtHistoricLow(item: MonitoredProduct) {
  const price = currentOffer(item);
  return price != null && item.previousFinalPrice != null && item.allTimeLow != null && price <= item.allTimeLow;
}

export function isAtTarget(item: MonitoredProduct) {
  const price = currentOffer(item);
  return price != null && item.targetPrice != null && price <= item.targetPrice;
}

export function matchesFilter(item: MonitoredProduct, filter: WatchlistFilter): boolean {
  const change = priceChange(item);
  switch (filter) {
    case 'dropped': return change !== null && change < 0;
    case 'unchanged': return change !== null && change >= 0;
    case 'low': return isAtHistoricLow(item);
    case 'target': return isAtTarget(item);
    case 'paused': return Boolean(item.pausedAt);
    case 'failed': return Boolean(item.lastCollectionError && !item.pausedAt);
    case 'all': return true;
  }
}

interface ProductListResponse {
  revision?: string;
  unchanged?: boolean;
  products?: MonitoredProduct[];
  order?: string[];
  changed?: MonitoredProduct[];
  message?: string;
}

async function readProductList(query: string, signal: AbortSignal) {
  const res = await fetch('/api/products' + query, { signal, cache: 'no-store' });
  const data = await res.json().catch(() => null) as ProductListResponse | null;
  signal.throwIfAborted();
  if (!res.ok || !data) throw new Error(data?.message || '暂时无法读取关注列表');
  return data;
}

function mergeProducts(previous: MonitoredProduct[] | undefined, data: ProductListResponse): MonitoredProduct[] | undefined {
  if (Array.isArray(data.products)) return data.products;
  if (!previous) return;
  if (data.unchanged === true) return previous;
  if (!Array.isArray(data.changed) || !Array.isArray(data.order)) return;
  const byKey = new Map(previous.map(item => [item.key, item] as const));
  for (const product of data.changed) byKey.set(product.key, product);
  const next: MonitoredProduct[] = [];
  for (const key of data.order) {
    const product = byKey.get(key);
    if (!product) return;
    next.push(product);
    byKey.delete(key);
  }
  return next;
}

export function useProductList(visible: boolean) {
  const [products, setProducts] = useState<MonitoredProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncedAt, setSyncedAt] = useState<Date | null>(null);
  const activeRead = useRef<AbortController | null>(null);
  const snapshot = useRef<{ revision: string; products: MonitoredProduct[] } | null>(null);

  const sync = useCallback(async () => {
    if (activeRead.current || document.hidden) return;
    const controller = new AbortController();
    activeRead.current = controller;
    setLoading(true);
    try {
      const previous = snapshot.current;
      const query = previous?.revision ? '?delta=1&since=' + encodeURIComponent(previous.revision) : '';
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      let data = await readProductList(query, signal);
      let next = mergeProducts(previous?.products, data);
      if (!next && query) {
        // Only an unusable delta warrants a second read. Both reads share one deadline.
        data = await readProductList('', signal);
        next = mergeProducts(undefined, data);
      }
      signal.throwIfAborted();
      if (!next) throw new Error('服务器没有返回有效的关注列表');
      snapshot.current = { revision: data.revision ?? '', products: next };
      setProducts(next);
      setSyncedAt(new Date());
      setError('');
    } catch (err) {
      if (!controller.signal.aborted) {
        snapshot.current = null;
        setError(err instanceof TypeError ? '无法连接服务器' :
          err instanceof Error && err.name === 'TimeoutError' ? '读取关注列表超时' :
          err instanceof Error ? err.message : '关注列表同步失败');
      }
    } finally {
      if (activeRead.current === controller) {
        activeRead.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void sync();
    const timer = window.setInterval(sync, 60000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
      activeRead.current?.abort();
      activeRead.current = null;
    };
  }, [visible, sync]);

  // Discard any response started before a successful add, refresh, edit or removal.
  function applyUpdate(update: MonitoredProduct | { removedKey: string }) {
    activeRead.current?.abort();
    activeRead.current = null;
    // Keep the last server snapshot separate. The next delta also covers this mutation.
    setLoading(false);
    setProducts(previous => {
      if ('removedKey' in update) return previous.filter(item => item.key !== update.removedKey);
      if (!previous.some(item => item.key === update.key)) return [update, ...previous];
      return previous.map(item => item.key === update.key ? update : item);
    });
  }

  const forceSync = useCallback(() => {
    activeRead.current?.abort();
    activeRead.current = null;
    snapshot.current = null;
    return sync();
  }, [sync]);

  return { products, loading, error, syncedAt, sync, forceSync, applyUpdate };
}
