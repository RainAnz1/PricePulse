import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { currentOffer, formatPrice, formatSampleTime, isAtHistoricLow, matchesFilter, priceChange, useProductList } from './watchlist';
import { WatchlistRow } from './WatchlistRow';
import type { MonitoredProduct, ProductAction, WatchlistFilter } from './watchlist';
import { PriceTarget } from './PriceTarget';
import { MonitoringSettings, WatchlistTransfer } from './WatchlistTools';
import type { MonitoringPreferences } from './WatchlistTools';
import { exportPriceHistory } from './exports';
import { usePlatformAccount } from './accounts';
import { AccountPanel } from './AccountPanel';
import { browserInteractionId, verificationHeaders, verificationBase, RemoteBrowserViewport } from './RemoteBrowserViewport';
import './style.css';

type NavPage = 'home' | 'sessions' | 'feishu';
type TimeRangePreset = '3d' | '7d' | '15d' | '30d' | 'custom';

interface FeishuOptions {
  enabled: boolean;
  notifyOnPriceDrop: boolean;
  notifyOnDelist: boolean;
  notifyOnSessionExpire: boolean;
}

const pushKindLabels = {
  drop: '降价提醒',
  target: '目标价提醒',
  delist: '无货或下架提醒',
  session: '登录失效提醒',
  test: '测试卡片',
};

interface FeishuConfigState extends FeishuOptions {
  version: string;
  hasWebhook: boolean;
  hasSecret: boolean;
  lastPushAt?: string;
  lastPushStatus?: 'success' | 'error' | 'unknown';
  lastPushKind?: keyof typeof pushKindLabels;
}

interface FeishuChanges extends Partial<FeishuOptions> {
  webhookUrl?: string;
  secret?: string;
  clearWebhook?: boolean;
  clearSecret?: boolean;
}

async function readFeishuSettings(response: Response) {
  const data = await response.json().catch(() => null) as (FeishuConfigState & { message?: string }) | null;
  if (!response.ok) throw new Error(data?.message || '飞书设置暂时不可用');
  if (!data || typeof data.version !== 'string' || [data.hasWebhook, data.hasSecret, data.enabled, data.notifyOnPriceDrop,
    data.notifyOnDelist, data.notifyOnSessionExpire].some(value => typeof value !== 'boolean')) {
    throw new Error('无法识别飞书设置，请检查服务版本');
  }
  return data;
}

function FeishuPushStatus({ config }: { config: FeishuConfigState }) {
  const { lastPushAt, lastPushStatus, lastPushKind } = config;
  if (!lastPushStatus && !lastPushAt) return null;
  const kind = lastPushKind && Object.hasOwn(pushKindLabels, lastPushKind) ? pushKindLabels[lastPushKind] : '';
  const time = lastPushAt && Number.isFinite(Date.parse(lastPushAt)) ? new Date(lastPushAt).toLocaleString('zh-CN') : '';
  return (
    <div className="apple-callout">
      最近推送{kind && ` · ${kind}`}{time && ` · ${time}`} ·{' '}
      {lastPushStatus === 'success' ? <span className="status-text green">发送成功</span>
        : lastPushStatus === 'error' ? <span className="status-text red">发送失败，请检查机器人地址和签名设置</span>
          : '结果未确认，请先查看群消息以免重复发送'}
    </div>
  );
}

function toDateInputValue(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function ApplePriceDetail({ product }: { product: MonitoredProduct }) {
  const rawPoints = product.priceHistory || [];
  const coupons = Array.isArray(product.coupons) ? product.coupons : [];
  const hasPrice = rawPoints.length > 0;
  const offer = currentOffer(product);
  const totalSaved = offer == null ? 0 : Math.max(0, product.pagePrice - offer);
  const isAtLow = isAtHistoricLow(product);
  const change = priceChange(product);

  // 预设包含今天。每次同步商品时按本地日历更新，手选日期则固定不动。
  const [preset, setPreset] = useState<TimeRangePreset>('15d');
  const [customDates, setCustomDates] = useState({ start: '', end: '' });
  const today = new Date();
  const from = new Date(today);
  if (preset !== 'custom') from.setDate(today.getDate() - parseInt(preset, 10) + 1);
  const startDate = preset === 'custom' ? customDates.start : toDateInputValue(from);
  const endDate = preset === 'custom' ? customDates.end : toDateInputValue(today);
  const rangeError = !startDate || !endDate ? '请选择开始日期和结束日期'
    : startDate > endDate ? '开始日期不能晚于结束日期' : '';

  // 历史记录默认只显示 3 条，可按需展开
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [exportError, setExportError] = useState('');

  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [dragStart, setDragStart] = useState<{ clientX: number; range: [number, number] } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(880);
  const height = Math.min(250, Math.max(180, Math.round(width / 2)));
  const padLeft = 62;
  const padRight = 24;
  const padTop = 28;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  // 根据面板实际宽度绘图，避免在手机上把坐标文字一起缩小。
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.max(220, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function applyPreset(nextPreset: Exclude<TimeRangePreset, 'custom'>) {
    setPreset(nextPreset);
    setZoomRange(null);
    setHoverIdx(null);
  }

  // 根据选定的时间区间过滤价格采样点（同时作用于上方走势图与下方历史价格表）
  const filteredPoints = useMemo(() => {
    if (rangeError || rawPoints.length === 0) return [];
    const startMs = new Date(`${startDate}T00:00:00`).getTime();
    const endMs = new Date(`${endDate}T23:59:59.999`).getTime();

    return rawPoints.filter(pt => {
      const t = new Date(pt.timestamp).getTime();
      return t >= startMs && t <= endMs;
    });
  }, [rawPoints, startDate, endDate, rangeError]);

  // 保留期滚动后索引可能对应不同记录，不能再沿用旧的选中点。
  useEffect(() => {
    setZoomRange(null);
    setHoverIdx(null);
    setDragStart(null);
  }, [product.key, startDate, endDate, filteredPoints[0]?.timestamp]);

  useEffect(() => {
    setShowAllHistory(false);
    setExportError('');
  }, [product.key, startDate, endDate]);

  // 当前滚轮缩放后的可见走势采样点
  const activeRange: [number, number] = useMemo(() => {
    const total = filteredPoints.length;
    if (total <= 1) return [0, 0];
    if (!zoomRange) return [0, total - 1];
    const s = Math.max(0, Math.min(total - 2, zoomRange[0]));
    const e = Math.max(s + 1, Math.min(total - 1, zoomRange[1]));
    return [s, e];
  }, [filteredPoints.length, zoomRange]);

  const visiblePoints = useMemo(
    () => filteredPoints.slice(activeRange[0], activeRange[1] + 1),
    [filteredPoints, activeRange],
  );

  const isZoomed =
    filteredPoints.length > 2 &&
    (activeRange[0] > 0 || activeRange[1] < filteredPoints.length - 1);
  const zoomFactor =
    filteredPoints.length > 1
      ? Number(((filteredPoints.length - 1) / Math.max(1, activeRange[1] - activeRange[0])).toFixed(1))
      : 1;

  // 普通滚轮仍滚动页面。部分浏览器在按下 Shift 时使用横向滚轮分量。
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const delta = e.deltaY || e.deltaX;
      if (!e.shiftKey || e.ctrlKey || e.metaKey || !delta || filteredPoints.length <= 2) return;
      e.preventDefault();

      const rect = el.getBoundingClientRect();
      const cursorX = (e.clientX - rect.left) * width / Math.max(1, rect.width);
      const cursorRatio = Math.max(0, Math.min(1, (cursorX - padLeft) / plotW));

      const total = filteredPoints.length;
      const curStart = activeRange[0];
      const curEnd = activeRange[1];
      const curSpan = curEnd - curStart;

      const zoomIn = delta < 0;
      const deltaSpan = Math.max(1, Math.round(curSpan * 0.22));
      const nextSpan = zoomIn
        ? Math.max(1, curSpan - deltaSpan)
        : Math.min(total - 1, curSpan + deltaSpan);

      if (nextSpan === curSpan) return;
      setHoverIdx(null);
      setDragStart(null);
      if (nextSpan >= total - 1) {
        setZoomRange(null);
        return;
      }

      const anchorIdx = curStart + cursorRatio * curSpan;
      let nextStart = Math.round(anchorIdx - cursorRatio * nextSpan);
      let nextEnd = nextStart + nextSpan;

      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = nextSpan;
      }
      if (nextEnd > total - 1) {
        nextEnd = total - 1;
        nextStart = Math.max(0, nextEnd - nextSpan);
      }

      setZoomRange([nextStart, nextEnd]);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [filteredPoints.length, activeRange, width, plotW]);

  // 指针移动只更新读数，采样区间和图表尺寸不变时复用路径。
  const {
    yMin, yMax, finalCoords, pageCoords, finalPath, pagePath, areaPath, rangeLow, lowY, firstQuoteIndex, hasGap,
  } = useMemo(() => {
    const quotes = visiblePoints.flatMap(p => p.inStock && p.finalPrice !== null ? [p.finalPrice] : []);
    const rangeLow = quotes.length > 1 ? Math.min(...quotes) : null;
    const allValues = [...quotes, ...visiblePoints.map(p => p.pagePrice)];
    const minVal = allValues.length ? Math.min(...allValues) : 0;
    const maxVal = Math.max(0, ...allValues);
    const span = Math.max(10, maxVal - minVal);
    const yMin = Math.max(0, Math.floor(minVal - span * 0.2));
    const yMax = Math.ceil(maxVal + span * 0.2);
    const getX = (idx: number) =>
      visiblePoints.length <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (visiblePoints.length - 1)) * plotW;
    const getY = (val: number) => padTop + plotH - ((val - yMin) / Math.max(1, yMax - yMin)) * plotH;

    const pageCoords = visiblePoints.map((point, i) => ({
      x: getX(i), y: getY(point.pagePrice), point,
      gapBefore: i > 0 && Date.parse(point.timestamp) - Date.parse(visiblePoints[i - 1].timestamp) >
        Math.max(3, (point.intervalHours ?? 1) * 1.5) * 60 * 60 * 1000,
    }));
    const hasGap = pageCoords.some(c => c.gapBefore);
    const finalCoords = pageCoords.map(({ x, point }) =>
      point.inStock && point.finalPrice !== null ? { x, y: getY(point.finalPrice) } : null);
    const firstQuoteIndex = finalCoords.findIndex(Boolean);
    const finalPath = finalCoords.map((c, i) => c
      ? `${finalCoords[i - 1] && !pageCoords[i].gapBefore ? 'L' : 'M'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}` : '').join(' ');
    const pagePath = pageCoords.map((c, i) =>
      `${i === 0 || c.gapBefore ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
    const areaPath = pageCoords.length > 1 && !hasGap && finalCoords.every(Boolean)
      ? `${finalPath} L ${pageCoords.at(-1)!.x.toFixed(1)} ${padTop + plotH} L ${pageCoords[0].x.toFixed(1)} ${padTop + plotH} Z`
      : '';
    const lowY = rangeLow === null ? null : getY(rangeLow);
    return { yMin, yMax, finalCoords, pageCoords, finalPath, pagePath, areaPath, rangeLow, lowY, firstQuoteIndex, hasGap };
  }, [visiblePoints, plotW, plotH]);

  function inspectPoint(e: React.PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary || visiblePoints.length <= 1) return;
    const rect = e.currentTarget.getBoundingClientRect();

    if (dragStart && isZoomed) {
      const dxRatio = (e.clientX - dragStart.clientX) * width / Math.max(1, rect.width) / plotW;
      const spanCount = dragStart.range[1] - dragStart.range[0];
      const shift = Math.round(-dxRatio * spanCount);
      const total = filteredPoints.length;
      const nextStart = Math.max(0, Math.min(total - 1 - spanCount, dragStart.range[0] + shift));
      setZoomRange([nextStart, nextStart + spanCount]);
      return;
    }

    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * width;
    const clampedX = Math.max(padLeft, Math.min(width - padRight, relX));
    const ratio = (clampedX - padLeft) / plotW;
    const idx = Math.max(0, Math.min(visiblePoints.length - 1, Math.round(ratio * (visiblePoints.length - 1))));
    setHoverIdx(idx);
  }

  function startInspection(e: React.PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    if (e.pointerType !== 'mouse' || !isZoomed) {
      inspectPoint(e);
      return;
    }
    setHoverIdx(null);
    setDragStart({ clientX: e.clientX, range: activeRange });
  }

  function endInspection(e: React.PointerEvent<SVGSVGElement>) {
    setDragStart(null);
    // 手指离开时保留选中的价格，方便读数。上下滚动导致取消时清除。
    if (e.pointerType === 'mouse' || e.type === 'pointercancel') setHoverIdx(null);
  }

  const activeHoverCoord = hoverIdx === null ? pageCoords.at(-1) : pageCoords[hoverIdx];
  const activeFinalCoord = hoverIdx === null ? undefined : finalCoords[hoverIdx];
  const activeFinalPrice = activeHoverCoord?.point.finalPrice ?? null;
  const firstFinalPrice = visiblePoints[firstQuoteIndex]?.finalPrice ?? null;
  const deltaFromStart = activeHoverCoord?.point.inStock && activeFinalPrice !== null && firstFinalPrice !== null &&
    (hoverIdx ?? visiblePoints.length - 1) > firstQuoteIndex
    ? Number((activeFinalPrice - firstFinalPrice).toFixed(2)) : null;
  const deltaPercent = deltaFromStart !== null && firstFinalPrice
    ? ((deltaFromStart / firstFinalPrice) * 100).toFixed(2) : '0.00';

  // 展开后也不随图表指针移动重复格式化整张表。
  const historyRows = useMemo(() => {
    const points = showAllHistory ? [...filteredPoints] : filteredPoints.slice(-3);
    return points.reverse().map(pt => (
      <tr key={pt.timestamp}>
        <td className="sf-mono">{formatSampleTime(Date.parse(pt.timestamp))}</td>
        <td className={`num sf-mono${pt.inStock ? ' price-highlight' : ''}`}>{pt.finalPrice === null ? '—' : `¥${formatPrice(pt.finalPrice)}`}</td>
        <td className="num sf-mono">¥{formatPrice(pt.pagePrice)}</td>
        <td className="num sf-mono">{pt.couponPrice != null ? `¥${formatPrice(pt.couponPrice)}` : '—'}</td>
        <td className="num sf-mono">{pt.subsidyPrice != null ? `¥${formatPrice(pt.subsidyPrice)}` : '—'}</td>
        <td>
          <span className={pt.inStock ? 'status-text green' : 'status-text red'}>
            {pt.stockText || (pt.inStock ? '在售' : '无货')}
          </span>
        </td>
        <td className="secondary-text">{pt.note || '—'}</td>
      </tr>
    ));
  }, [filteredPoints, showAllHistory]);

  const lastIndex = visiblePoints.length - 1;
  const tickCount = Math.min(visiblePoints.length, 7, Math.floor(plotW / 65) + 1);
  const tickIndexes = new Set(Array.from({ length: tickCount }, (_, i) =>
    Math.round(i * lastIndex / Math.max(1, tickCount - 1))));
  const sameDay = visiblePoints.length > 0 &&
    toDateInputValue(new Date(visiblePoints[0].timestamp)) === toDateInputValue(new Date(visiblePoints[lastIndex].timestamp));

  return (
    <div className="detail-stack">
      {/* Apple Store 风格四格参数摘要 */}
      <div className="apple-metrics-grid">
        <div className="apple-metric-tile featured">
          <div className="tile-top">
            <span>{hasPrice && !product.inStock ? '无货时报价' :
              product.pausedAt || product.awaitingRefresh || product.lastCollectionError ? '上次到手价' : '预估到手价'}</span>
            {isAtLow && <span className="apple-badge blue">当前史低</span>}
          </div>
          <div className="tile-price">{product.finalPrice === null ? (hasPrice ? '未采到' : '待采集') : `¥${formatPrice(product.finalPrice)}`}</div>
          {change !== null ? (
            <div className={`tile-caption status-text ${change < 0 ? 'green' : change > 0 ? 'red' : ''}`}>
              {change === 0 ? '与上次到手价持平' : `较上次${change < 0 ? '降' : '涨'} ¥${formatPrice(Math.abs(change))}`}
            </div>
          ) : product.previousFinalPrice != null && product.finalPrice === null ? (
            <div className="tile-caption">上次到手价 ¥{formatPrice(product.previousFinalPrice)}</div>
          ) : offer != null && product.previousFinalPrice == null && (
            <div className="tile-caption">首次记录到手价</div>
          )}
          {product.allTimeLow != null && product.previousFinalPrice != null && (
            <div className="tile-caption">监控最低 ¥{formatPrice(product.allTimeLow)}
              {product.allTimeLowAt && ` · ${new Date(product.allTimeLowAt).toLocaleDateString('zh-CN')}`}
            </div>
          )}
        </div>

        <div className="apple-metric-tile">
          <div className="tile-top">
            <span>页面参考价</span>
          </div>
          <div className="tile-price-sm">{hasPrice ? `¥${formatPrice(product.pagePrice)}` : '待采集'}</div>
          {totalSaved > 0 && <div className="tile-caption">到手比标价省 ¥{formatPrice(totalSaved)}</div>}
          {product.allTimeHigh != null && rawPoints.length > 1 && (
            <div className="tile-caption">监控最高标价 ¥{formatPrice(product.allTimeHigh)}</div>
          )}
        </div>

        <div className="apple-metric-tile">
          <div className="tile-top">
            <span>{product.couponPrice != null ? '券后价' : '商品优惠'}</span>
            {hasPrice && product.couponDiscount > 0 && <span className="apple-badge neutral">-¥{formatPrice(product.couponDiscount)}</span>}
          </div>
          {(product.couponPrice != null || coupons.length === 0) && (
            <div className="tile-price-sm">
              {product.couponPrice != null ? `¥${formatPrice(product.couponPrice)}` : hasPrice ? '暂未检出' : '待采集'}
            </div>
          )}
          {coupons.map(promotion => (
            <div key={promotion} className="tile-caption">{promotion}</div>
          ))}
        </div>

        <div className="apple-metric-tile">
          <div className="tile-top">
            <span>国补后价格</span>
            {product.hasSubsidy && product.subsidyDiscount > 0 && <span className="apple-badge green">-¥{formatPrice(product.subsidyDiscount)}</span>}
          </div>
          <div className="tile-price-sm">
            {product.hasSubsidy && product.subsidyPrice != null
              ? `¥${formatPrice(product.subsidyPrice)}`
              : hasPrice ? '暂未检出' : '待采集'}
          </div>
          {product.subsidyLabel && <div className="tile-caption">{product.subsidyLabel}</div>}
        </div>
      </div>

      {/* 统一时间区间筛选栏（同时联动控制价格走势图 + 下方历史价格记录表） */}
      <div className="unified-filter-bar">
        <div className="filter-left">
          <span className="filter-title">时间范围</span>
          <div className="apple-segmented">
            {(['3d', '7d', '15d', '30d'] as const).map(key => {
              const labelMap = { '3d': '3天', '7d': '7天', '15d': '15天', '30d': '30天' };
              return (
                <button
                  key={key}
                  type="button"
                  className={preset === key ? 'active' : ''}
                  aria-pressed={preset === key}
                  onClick={() => applyPreset(key)}
                >
                  {labelMap[key]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="filter-right">
          <div className="date-range-picker">
            <span>自定义区间</span>
            <input
              type="date"
              aria-label="开始日期"
              aria-invalid={Boolean(rangeError)}
              value={startDate}
              onChange={e => {
                setPreset('custom');
                setCustomDates({ start: e.target.value, end: endDate });
              }}
            />
            <span className="range-to">至</span>
            <input
              type="date"
              aria-label="结束日期"
              aria-invalid={Boolean(rangeError)}
              value={endDate}
              onChange={e => {
                setPreset('custom');
                setCustomDates({ start: startDate, end: e.target.value });
              }}
            />
          </div>
        </div>
      </div>

      <div className="apple-chart-block" ref={chartBoxRef}>
        {activeHoverCoord && <div className="stocks-hud-bar">
          <div className="hud-primary">
            <span className="hud-tag">{!activeHoverCoord.point.inStock ? '无货时报价' : hoverIdx !== null ? '选中到手价' : '区间末次到手价'}</span>
            <strong className="sf-mono hud-price">
              {activeFinalPrice === null ? '未采到' : `¥${formatPrice(activeFinalPrice)}`}
            </strong>
            {deltaFromStart !== null && <span className={`sf-mono hud-delta ${deltaFromStart < 0 ? 'down' : deltaFromStart > 0 ? 'up' : ''}`}>
              {deltaFromStart === 0 ? '与区间首价持平' :
                `较区间首价${deltaFromStart > 0 ? '涨' : '降'} ¥${formatPrice(Math.abs(deltaFromStart))} (${deltaFromStart > 0 ? '+' : ''}${deltaPercent}%)`}
            </span>}
          </div>

          <div className="hud-meta sf-mono">
            <span>
              {new Date(activeHoverCoord.point.timestamp).toLocaleString('zh-CN', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span>标价 ¥{formatPrice(activeHoverCoord.point.pagePrice)}</span>
            {!activeHoverCoord.point.inStock && <span className="status-text red">当时无货</span>}
            {activeHoverCoord.point.couponPrice != null && (
              <span>券后 ¥{formatPrice(activeHoverCoord.point.couponPrice)}</span>
            )}
            {activeHoverCoord.point.subsidyPrice != null && (
              <span>国补后 ¥{formatPrice(activeHoverCoord.point.subsidyPrice)}</span>
            )}
          </div>

          {visiblePoints.length > 1 && <div className="hud-controls">
            {filteredPoints.length > 2 && <span className="zoom-tip">
              {isZoomed ? `已放大 ${zoomFactor} 倍，拖动平移` : 'Shift + 滚轮缩放'}
            </span>}
            <span className="touch-tip">
              {hoverIdx === null ? '轻触或左右滑动查看价格' : (
                <button type="button" className="reset-zoom-btn" onClick={() => setHoverIdx(null)}>回到区间末次</button>
              )}
            </span>
            {isZoomed && (
              <button type="button" className="reset-zoom-btn" onClick={() => {
                setZoomRange(null);
                setHoverIdx(null);
              }}>
                重置缩放
              </button>
            )}
          </div>}
        </div>}

        {visiblePoints.length > 0 && <div className="block-header">
          <div className="apple-legend">
            {firstQuoteIndex >= 0 && <span>
              <i className="legend-indicator blue" /> 有货到手价
            </span>}
            <span>
              <i className="legend-indicator gray" /> 页面参考价
            </span>
            {rangeLow !== null && <span>
              <i className="legend-indicator green" /> 区间最低到手价 ¥{formatPrice(rangeLow)}
            </span>}
          </div>
          <span className="block-sub">
            {isZoomed ? `显示 ${visiblePoints.length} / ${filteredPoints.length} 条` : `共 ${filteredPoints.length} 条记录`}
            {visiblePoints.length > 1 && ' · 按采集顺序等距排列'}
            {hasGap && ' · 采集间断处断线'}
          </span>
        </div>}

        <div className="stocks-svg-stage">
          {visiblePoints.length > 0 ? <svg
            ref={svgRef}
            viewBox={`0 0 ${width} ${height}`}
            className={`apple-chart-svg ${isZoomed ? 'grab-cursor' : 'crosshair-cursor'}`}
            role="img"
            aria-label="价格走势，详细数据见下方历史价格记录"
            onPointerMove={inspectPoint}
            onPointerDown={startInspection}
            onPointerUp={endInspection}
            onPointerLeave={endInspection}
            onPointerCancel={endInspection}
          >
            <defs>
              <linearGradient id="appleBlueFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="oklch(0.555 0.195 253)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="oklch(0.555 0.195 253)" stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
              const y = padTop + ratio * plotH;
              const labelVal = Number((yMax - ratio * (yMax - yMin)).toFixed(2));
              return (
                <g key={idx}>
                  <line x1={padLeft} y1={y} x2={width - padRight} y2={y} className="apple-grid-line" />
                  <text x={padLeft - 10} y={y + 3.5} textAnchor="end" className="apple-axis-label">
                    ¥{labelVal}
                  </text>
                </g>
              );
            })}

            {lowY !== null && <line x1={padLeft} y1={lowY} x2={width - padRight} y2={lowY} className="apple-low-line" />}
            {areaPath && <path d={areaPath} fill="url(#appleBlueFill)" />}
            <path d={pagePath} fill="none" className="apple-page-line" />
            {finalPath && <path d={finalPath} fill="none" className="apple-final-line" />}

            {/* 采样点与 X 轴时间刻度 */}
            {pageCoords.map((c, idx) => {
              const final = finalCoords[idx];
              const isHovered = hoverIdx === idx;
              const showTick = tickIndexes.has(idx);
              const isolated = final && !finalCoords[idx - 1] && !finalCoords[idx + 1];
              const atGap = c.gapBefore || pageCoords[idx + 1]?.gapBefore;
              if (visiblePoints.length > plotW / 8 && !isHovered && !showTick && !isolated && !atGap) return null;
              return (
                <g key={idx}>
                  {(visiblePoints.length === 1 || atGap) && final && final.y !== c.y && (
                    <circle cx={c.x} cy={c.y} r="3.2" className="apple-page-dot-active" />
                  )}
                  <circle
                    cx={c.x}
                    cy={final?.y ?? c.y}
                    r={isHovered ? 5.5 : visiblePoints.length <= 16 ? 3.2 : 2.2}
                    className={final ? (isHovered ? 'apple-dot-active' : 'apple-dot') : 'apple-page-dot-active'}
                  />
                  {showTick && (
                    <text x={c.x} y={height - 10} textAnchor="middle" className="apple-axis-label">
                      {sameDay
                        ? new Date(c.point.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                        : new Date(c.point.timestamp).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}
                    </text>
                  )}
                </g>
              );
            })}

            {/* 鼠标悬停时的股市十字准星线与价格浮标 */}
            {hoverIdx !== null && activeHoverCoord && (
              <g className="crosshair-group">
                <line
                  x1={activeHoverCoord.x}
                  y1={padTop}
                  x2={activeHoverCoord.x}
                  y2={padTop + plotH}
                  className="crosshair-line"
                />
                <line
                  x1={padLeft}
                  y1={activeFinalCoord?.y ?? activeHoverCoord.y}
                  x2={width - padRight}
                  y2={activeFinalCoord?.y ?? activeHoverCoord.y}
                  className="crosshair-line-h"
                />
                <circle cx={activeHoverCoord.x} cy={activeHoverCoord.y} r="4" className="apple-page-dot-active" />
                {activeFinalCoord && <>
                  <circle cx={activeFinalCoord.x} cy={activeFinalCoord.y} r="9" className="apple-dot-halo" />
                  <circle cx={activeFinalCoord.x} cy={activeFinalCoord.y} r="4.5" className="apple-dot-active" />
                </>}
              </g>
            )}
          </svg> : (
            <div className="chart-empty" role="status">
              {rangeError || (rawPoints.length === 0
                ? '首次采集成功后，这里会显示价格走势和历史记录'
                : '所选日期内没有采集记录，请调整时间范围')}
              {!rangeError && rawPoints.length > 0 && (
                <button type="button" className="table-toggle-btn" onClick={() => {
                  setCustomDates({
                    start: toDateInputValue(new Date(rawPoints[0].timestamp)),
                    end: toDateInputValue(new Date(rawPoints[rawPoints.length - 1].timestamp)),
                  });
                  setPreset('custom');
                }}>查看全部记录</button>
              )}
            </div>
          )}

          {/* 悬停浮动详情气泡 */}
          {hoverIdx !== null && activeHoverCoord && width >= 450 && (
            <div
              className="stocks-floating-tooltip"
              style={{
                left: `${Math.min(width - 100, Math.max(100, activeHoverCoord.x))}px`,
              }}
            >
              <div className="tooltip-time sf-mono">
                {new Date(activeHoverCoord.point.timestamp).toLocaleString('zh-CN', {
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
              <div className="tooltip-row">
                <span>{activeHoverCoord.point.inStock ? '到手价' : '无货时报价'}</span>
                <strong className="sf-mono blue-text">{activeFinalPrice === null ? '未采到' : `¥${formatPrice(activeFinalPrice)}`}</strong>
              </div>
              <div className="tooltip-row">
                <span>页面标价</span>
                <span className="sf-mono">¥{formatPrice(activeHoverCoord.point.pagePrice)}</span>
              </div>
              {activeHoverCoord.point.couponPrice != null && (
                <div className="tooltip-row">
                  <span>券后价</span>
                  <span className="sf-mono">¥{formatPrice(activeHoverCoord.point.couponPrice)}</span>
                </div>
              )}
              {activeHoverCoord.point.subsidyPrice != null && (
                <div className="tooltip-row">
                  <span>国补到手</span>
                  <span className="sf-mono green-text">¥{formatPrice(activeHoverCoord.point.subsidyPrice)}</span>
                </div>
              )}
              {activeHoverCoord.point.note && <div className="tooltip-note">{activeHoverCoord.point.note}</div>}
            </div>
          )}
        </div>
      </div>

      {/* 历史价格采集记录表（与上方走势图共用时间筛选，默认只保留最新 3 条） */}
      {filteredPoints.length > 0 && <div className="apple-table-block">
        <div className="block-header">
          <div>
            <span className="block-title">历史价格记录</span>
            <span className="block-sub-inline">所选日期内共 {filteredPoints.length} 条</span>
          </div>
          <div className="button-group">
            <button type="button" className="table-toggle-btn" title="导出所选日期内的全部价格记录" onClick={() => {
              try { setExportError(''); exportPriceHistory(product, filteredPoints); }
              catch (err) { setExportError(err instanceof Error ? err.message : '历史导出失败'); }
            }}>导出 CSV</button>
            {filteredPoints.length > 3 && (
              <button type="button" className="table-toggle-btn" aria-expanded={showAllHistory}
                onClick={() => setShowAllHistory(prev => !prev)}>
                {showAllHistory ? '只看最近 3 条' : '展开全部'}
              </button>
            )}
          </div>
        </div>
        {exportError && <p className="status-text red" role="alert">{exportError}</p>}
        <div className="apple-table-wrap" key={`${product.key}-${startDate}-${endDate}`}
          tabIndex={0} role="region" aria-label="历史价格记录，可用方向键滚动">
          <table className="apple-table" aria-label="历史价格记录">
            <thead>
              <tr>
                <th>采集时间</th>
                <th className="num">到手价</th>
                <th className="num">页面标价</th>
                <th className="num">券后价</th>
                <th className="num">国补后价</th>
                <th>库存状态</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>{historyRows}</tbody>
          </table>
        </div>
      </div>}
    </div>
  );
}

function TaobaoVerificationDialog({ token, onDismiss, onCollected }: {
  token: string;
  onDismiss: (message: string, recheck?: boolean) => void;
  onCollected: (product: MonitoredProduct & { message?: string }) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  function cancel() {
    if (busy) return;
    void fetch(`${verificationBase}/cancel`, {
      method: 'POST', headers: verificationHeaders(token), keepalive: true,
    }).catch(() => {});
    onDismiss('已取消商品验证');
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`${verificationBase}/confirm`, {
        method: 'POST', headers: verificationHeaders(token), signal: AbortSignal.timeout(55000),
      });
      const data = (await response.json()) as MonitoredProduct & {
        message?: string; code?: string; verificationAvailable?: boolean;
      };
      if (response.ok) {
        if (!data?.key || !Array.isArray(data.priceHistory)) {
          onDismiss('未能读取验证后的商品记录，正在同步关注列表。', true);
          return;
        }
        onCollected(data);
      } else if (response.status >= 500 && !data.verificationAvailable) {
        onDismiss('未能确认验证后的采集结果，正在同步关注列表。', true);
      } else if ([403, 404, 409, 410].includes(response.status) || (data.code && !data.verificationAvailable)) {
        onDismiss(data.message || '商品验证已结束', true);
      } else {
        setMessage(data.message || '暂时无法继续采集');
      }
    } catch {
      onDismiss('未收到验证后的采集结果，正在同步关注列表。请先核对采集时间，避免重复采集。', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="product-verification-dialog"
      aria-labelledby="taobao-verification-title"
      onCancel={event => { event.preventDefault(); cancel(); }}
    >
      <h2 id="taobao-verification-title">淘宝商品验证</h2>
      {busy ? <div className="apple-callout" role="status">正在继续采集原商品，请稍候…</div> : <RemoteBrowserViewport
        platform="taobao"
        verificationToken={token}
        initialFrame={null}
        onLoggedIn={() => {}}
        onMessage={setMessage}
      />}
      <p role="status" className="product-verification-status">{message}</p>
      <div className="product-verification-actions">
        <button type="button" className="apple-btn-secondary" onClick={cancel} disabled={busy}>取消</button>
        <button type="button" className="apple-btn-primary" onClick={() => void confirm()} disabled={busy}>
          {busy ? '正在采集…' : '确定'}
        </button>
      </div>
    </dialog>
  );
}

function searchWatchlist(products: MonitoredProduct[], input: string) {
  const query = input.normalize('NFKC').trim().toLowerCase();
  if (!query) return products;

  // 搜索只读本地记录。商品详情页上的跟踪参数不影响匹配，同款指定了 SKU 则精确匹配。
  const link = input.match(/https?:\/\/[^\s"'<>)\]]+/i)?.[0];
  if (link) {
    let parsed: URL;
    try {
      const url = link.toLowerCase().replace(/&amp;/g, '&').replace(/[，。！？；、」】.,;!]+$/, '');
      parsed = new URL(url);
    } catch {
      return [];
    }
    const { hostname, pathname, searchParams } = parsed;
    const readId = (pathId: string | undefined, names: string[]) => {
      const ids = names.flatMap(name => searchParams.getAll(name));
      if (pathId) ids.push(pathId);
      return ids.length && ids.every(id => id === ids[0] && /^[1-9]\d*$/.test(id)) ? ids[0] : null;
    };
    if (['item.jd.com', 'item.m.jd.com', 'wqitem.jd.com'].includes(hostname)) {
      const id = readId(pathname.match(/\/(\d+)\.html$/)?.[1], ['sku', 'skuid', 'sku_id', 'wareid', 'id']);
      return products.filter(item => item.key.startsWith('jd:') && item.id === id);
    }
    if (!/^(item|h5\.m|main\.m|a\.m|world)\.taobao\.com$/.test(hostname) &&
        !/^(chaoshi\.)?detail(\.m)?\.tmall\.(com|hk)$/.test(hostname)) return [];
    const id = readId(pathname.match(/\/(?:i|item\/)(\d+)\.htm/)?.[1], ['id', 'itemid']);
    const skus = [...searchParams.getAll('skuid'), ...searchParams.getAll('sku_id')];
    return products.filter(item => item.key.startsWith('taobao:') && item.id === id && skus.every(sku => sku === item.skuId));
  }

  const identifier = query.match(/^(sku(?:[_\s]?id)?|(?:商品\s*)?id)\s*[:=#]?\s*(\d+)$/);
  if (identifier) {
    const field = identifier[1].startsWith('sku') ? 'skuId' : 'id';
    return products.filter(item => item[field] === identifier[2]);
  }
  const terms = query.split(/\s+/);
  return products.filter(item => {
    const text = [item.title, item.shopName, item.brandName, item.spec, item.platformLabel || item.platform,
      '商品 id', item.id, item.skuId && 'sku', item.skuId].join(' ').normalize('NFKC').toLowerCase();
    return terms.every(term => text.includes(term));
  });
}

function App() {
  const [activePage, setActivePage] = useState<NavPage>('home');
  const [url, setUrl] = useState('');
  const [importText, setImportText] = useState<string | null>(null);
  const [result, setResult] = useState('');
  const [productVerification, setProductVerification] = useState<{ token: string; clearInput: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const { products, loading: listLoading, error: listError, syncedAt, sync, forceSync, applyUpdate } = useProductList(activePage === 'home');
  const [selectedKey, setSelectedKey] = useState('');
  const [productAction, setProductAction] = useState<{
    key: string; kind: ProductAction;
  } | null>(null);
  const changingProducts = busy || productAction != null || productVerification != null;
  const canAddProduct = !changingProducts && Boolean(url.trim()) && (products.length > 0 || (!listLoading && !listError));
  const detailsRef = useRef<HTMLDivElement>(null);
  const [watchSearch, setWatchSearch] = useState<string>('');
  const [watchFilter, setWatchFilter] = useState<WatchlistFilter>('all');

  const jd = usePlatformAccount('jd', activePage === 'sessions');
  const taobao = usePlatformAccount('taobao', activePage === 'sessions');

  // 飞书推送配置
  const [savedFeishu, setSavedFeishu] = useState<FeishuConfigState | null>(null);
  const [feishuChanges, setFeishuChanges] = useState<FeishuChanges>({});
  const [feishuMessage, setFeishuMessage] = useState('');
  const [feishuAction, setFeishuAction] = useState<'read' | 'save' | 'test' | null>(null);
  const [feishuStale, setFeishuStale] = useState(false);
  const feishuBusy = feishuAction !== null;
  const feishuLocked = feishuBusy || feishuStale;
  const feishuConfig = { ...savedFeishu, ...feishuChanges };
  const feishuEnabled = Boolean(!feishuStale && savedFeishu?.hasWebhook && savedFeishu.enabled);
  const priceAlertsEnabled = !savedFeishu || feishuStale ? null : feishuEnabled && savedFeishu.notifyOnPriceDrop;
  const feishuStatus = !savedFeishu ? (feishuMessage ? '读取失败' : '读取中')
    : feishuStale ? '待重新读取'
    : !savedFeishu.hasWebhook ? '未配置' : feishuEnabled ? '已启用' : '已关闭';
  const feishuDirty = Boolean(feishuConfig.webhookUrl || feishuConfig.secret ||
    feishuConfig.clearWebhook || feishuConfig.clearSecret ||
    feishuConfig.enabled !== savedFeishu?.enabled ||
    feishuConfig.notifyOnPriceDrop !== savedFeishu?.notifyOnPriceDrop ||
    feishuConfig.notifyOnDelist !== savedFeishu?.notifyOnDelist ||
    feishuConfig.notifyOnSessionExpire !== savedFeishu?.notifyOnSessionExpire);

  // 切回设置或浏览器标签页时更新推送状态，不打断编辑，也不自动合并冲突草稿。
  const feishuPageOpen = useRef(false);
  useEffect(() => {
    const entering = !feishuPageOpen.current && activePage === 'feishu';
    feishuPageOpen.current = activePage === 'feishu';
    if (!feishuPageOpen.current || feishuDirty || feishuBusy || (feishuStale && savedFeishu)) return;
    const refresh = () => { if (!document.hidden) void loadFeishu(); };
    if (entering) refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [activePage, feishuDirty, feishuBusy, feishuStale, savedFeishu]);

  const searchResults = useMemo(() => searchWatchlist(products, watchSearch), [products, watchSearch]);

  const filteredWatchlist = useMemo(
    () => searchResults.filter(item => matchesFilter(item, watchFilter)),
    [searchResults, watchFilter],
  );
  const selectedProduct = filteredWatchlist.find(p => p.key === selectedKey) ?? filteredWatchlist[0];
  const filters: [WatchlistFilter, string][] = [
    ['all', '全部'], ['dropped', '降价'], ['unchanged', '未降'], ['low', '史低'],
  ];
  if (watchFilter === 'target' || products.some(item => item.targetPrice != null)) filters.push(['target', '达标']);
  if (watchFilter === 'paused' || products.some(item => item.pausedAt)) filters.push(['paused', '暂停']);
  if (watchFilter === 'failed' || products.some(item => matchesFilter(item, 'failed'))) filters.push(['failed', '失败']);

  // Keep the initially displayed SKU selected when another page adds a product to the top.
  useEffect(() => {
    if (selectedProduct && !products.some(product => product.key === selectedKey)) setSelectedKey(selectedProduct.key);
  }, [products, selectedKey, selectedProduct]);

  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(''), 15000);
    return () => window.clearTimeout(timer);
  }, [result]);

  useEffect(() => {
    const controller = new AbortController();
    void loadFeishu(controller.signal);

    return () => controller.abort();
  }, []);

  function selectProduct(key: string, focusDetails = false) {
    setSelectedKey(key);
    if (focusDetails || window.matchMedia('(max-width: 1080px)').matches) {
      requestAnimationFrame(() => {
        detailsRef.current?.focus({ preventScroll: true });
        detailsRef.current?.scrollIntoView({ block: 'start' });
      });
    }
  }

  function applyCollectedProduct(product: MonitoredProduct, reveal: boolean) {
    applyUpdate(product);
    if (reveal) {
      setWatchSearch('');
      setWatchFilter('all');
      selectProduct(product.key);
    }
  }

  async function saveProductSetting(
    item: MonitoredProduct, change: { targetPrice: number | null } | { paused: boolean } | MonitoringPreferences,
  ) {
    const kind = 'paused' in change ? 'monitoring' : 'targetPrice' in change ? 'target' : 'preferences';
    setProductAction({ key: item.key, kind });
    try {
      const res = await fetch(`/api/products/${encodeURIComponent(item.key)}/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...change,
          expectedCreatedAt: item.createdAt,
          expectedTargetPrice: kind === 'target' ? item.targetPrice ?? null : undefined,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json().catch(() => null) as { product?: MonitoredProduct; message?: string } | null;
      if (!res.ok || !data?.product || data.product.key !== item.key) {
        const message = data?.message || '无法确认监控设置，正在同步关注列表';
        if (res.status === 404 || res.status === 409) setResult(message);
        throw new Error(message);
      }
      applyUpdate(data.product);
      if (kind === 'preferences') setResult('已保存该规格的巡检设置。');
    } catch (err) {
      void forceSync();
      if (err instanceof TypeError || (err instanceof Error && err.name === 'TimeoutError')) {
        throw new Error('未收到保存结果，正在同步关注列表，请核对监控设置');
      }
      throw err;
    } finally {
      setProductAction(null);
    }
  }

  async function toggleMonitoring(item: MonitoredProduct) {
    const paused = !item.pausedAt;
    try {
      await saveProductSetting(item, { paused });
      setResult(paused ? '已暂停该规格的巡检和提醒，保留目标价和历史记录。' : '已恢复监控，将按原间隔巡检。');
    } catch (err) {
      setResult(err instanceof Error ? err.message : '监控状态更新失败');
    }
  }

  function reportCollectionFailure(action: '添加' | '刷新', reason: unknown, status?: number) {
    const message = typeof reason === 'string' && reason !== 'Internal server error' ? reason.replace(/[。\s]+$/, '') : '';
    if (status && status < 500 && status !== 408) {
      setResult(message || `${action}失败（HTTP ${status}）`);
      if (status === 404 || status === 409) void forceSync();
      return;
    }
    // 请求可能已经写入商品历史。只重读列表，不自动重复采集。
    const hint = reason instanceof Error && reason.name === 'TimeoutError' ? `${action}请求超时` : message || `未能确认${action}结果`;
    setResult(`${hint}。正在同步关注列表，请先核对商品和采集时间，避免重复采集。`);
    void forceSync();
  }

  async function parse(event: React.FormEvent) {
    event.preventDefault();
    if (!canAddProduct) return;
    setBusy(true);
    setResult('');
    try {
      const token = browserInteractionId();
      const response = await fetch('/api/products/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...verificationHeaders(token) },
        body: JSON.stringify({ url: url.trim() }),
        signal: AbortSignal.timeout(75000),
      });
      const data = await response.json().catch(() => null) as (MonitoredProduct & { message?: string; verificationAvailable?: boolean }) | null;
      if (!response.ok && data?.verificationAvailable) {
        setProductVerification({ token, clearInput: true });
        return;
      }
      if (!response.ok) return reportCollectionFailure('添加', data?.message, response.status);
      if (!data?.key || typeof data.title !== 'string' || !Array.isArray(data.priceHistory)) {
        return reportCollectionFailure('添加', null);
      }
      setResult(`${data.platformLabel || data.platform} · ${data.title.slice(0, 34)} — ${data.message || '已保存监控记录'}`);
      applyCollectedProduct(data, true);
      setUrl('');
    } catch (error) {
      reportCollectionFailure('添加', error);
    } finally {
      setBusy(false);
    }
  }

  async function refreshProduct(item: MonitoredProduct) {
    setProductAction({ key: item.key, kind: 'refresh' });
    setResult('');
    try {
      const token = browserInteractionId();
      const query = new URLSearchParams();
      if (item.createdAt) query.set('expectedCreatedAt', item.createdAt);
      const res = await fetch(`/api/products/${encodeURIComponent(item.key)}/refresh?${query}`, {
        method: 'POST', headers: verificationHeaders(token), signal: AbortSignal.timeout(65000),
      });
      const data = await res.json().catch(() => null) as { product?: MonitoredProduct; message?: string; verificationAvailable?: boolean } | null;
      if (!res.ok && data?.verificationAvailable) {
        setProductVerification({ token, clearInput: false });
        return;
      }
      if (!res.ok) return reportCollectionFailure('刷新', data?.message, res.status);
      if (!data?.product || data.product.key !== item.key || !Array.isArray(data.product.priceHistory)) {
        return reportCollectionFailure('刷新', null);
      }
      applyCollectedProduct(data.product, false);
      setResult(data.message || '已刷新价格');
    } catch (err) {
      reportCollectionFailure('刷新', err);
    } finally {
      setProductAction(null);
    }
  }

  async function removeProduct(item: MonitoredProduct) {
    const sku = item.skuId ? `SKU ${item.skuId}` : `商品 ID ${item.id}`;
    const warning = item.priceHistory.length ? `该规格的 ${item.priceHistory.length} 条价格记录也将删除，无法恢复。` : '';
    const hint = !item.pausedAt && warning ? '如需保留记录，可以取消后选择「暂停」。' : '';
    if (!window.confirm(`移除「${item.title}」的监控？\n${item.spec} · ${sku}\n\n${warning}${hint}`)) return;
    setProductAction({ key: item.key, kind: 'remove' });
    setResult('');
    try {
      const query = new URLSearchParams({ compact: '1' });
      if (item.createdAt) query.set('expectedCreatedAt', item.createdAt);
      const res = await fetch(`/api/products/${encodeURIComponent(item.key)}?${query}`, {
        method: 'DELETE', signal: AbortSignal.timeout(10000),
      });
      const data = await res.json().catch(() => null) as { removedKey?: string; products?: MonitoredProduct[]; message?: string } | null;
      const removed = data?.removedKey === item.key ||
        (Array.isArray(data?.products) && data.products.every(product => product.key !== item.key));
      if (!res.ok || !removed) throw new Error(data?.message || '无法确认移除结果，正在同步关注列表');
      applyUpdate({ removedKey: item.key });
      setResult(`已移除「${item.title.slice(0, 30)}」· ${sku}`);
    } catch (err) {
      setResult(err instanceof TypeError || (err instanceof Error && err.name === 'TimeoutError')
        ? '未收到移除结果，正在重新读取关注列表' : err instanceof Error ? err.message : '移除商品失败');
      void forceSync();
    } finally {
      setProductAction(null);
    }
  }

  function editFeishu(changes: FeishuChanges) {
    setFeishuChanges(prev => ({ ...prev, ...changes }));
    setFeishuMessage('');
  }

  async function loadFeishu(signal?: AbortSignal, feedback = '') {
    setFeishuAction('read');
    setFeishuMessage(feedback);
    try {
      const timeout = AbortSignal.timeout(10000);
      const response = await fetch('/api/feishu/config', {
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const data = await readFeishuSettings(response);
      if (signal?.aborted) return;
      if (feedback && data.version !== savedFeishu?.version) {
        setFeishuMessage(`飞书设置已变更，本次测试使用的是原配置。${feedback}`);
      }
      setSavedFeishu(data);
      // 仅在成功重读后丢弃旧草稿，包括改动后又恢复原值的选项。
      setFeishuChanges({});
      setFeishuStale(false);
    } catch (err) {
      if (signal?.aborted) return;
      const error = err instanceof Error && err.name === 'Error' ? err.message : '读取飞书设置失败，请检查连接后重试';
      setFeishuStale(true);
      setFeishuMessage(feedback ? `${feedback.replace(/。$/, '')}。${error}` : error);
    } finally {
      if (!signal?.aborted) setFeishuAction(null);
    }
  }

  function feishuConflict() {
    setFeishuStale(true);
    setFeishuMessage(feishuDirty
      ? '其他页面已更改飞书设置。本次未保存，草稿已保留。请重新读取后再编辑。'
      : '其他页面已更改飞书设置。本次未发送测试卡片，请重新读取并确认设置。');
  }

  async function saveFeishu(event: React.FormEvent) {
    event.preventDefault();
    if (!savedFeishu || feishuLocked || !feishuDirty) return;
    setFeishuAction('save');
    setFeishuMessage('');
    try {
      const res = await fetch('/api/feishu/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...feishuChanges, enabled: feishuConfig.enabled, expectedVersion: savedFeishu.version }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 409) return feishuConflict();
      const data = await readFeishuSettings(res);
      setSavedFeishu(data);
      setFeishuChanges({});
      setFeishuMessage(data.message || '飞书设置已保存');
    } catch (err) {
      setFeishuMessage(err instanceof Error && err.name === 'Error' ? err.message : '无法确认保存结果，草稿已保留。请重新读取设置核对。');
    } finally {
      setFeishuAction(null);
    }
  }

  async function testFeishuPush() {
    if (feishuLocked || feishuDirty || !savedFeishu?.hasWebhook) return;
    setFeishuAction('test');
    setFeishuMessage('');
    let feedback = '未收到测试请求的确认，请先查看飞书群消息，避免重复发送。';
    try {
      const res = await fetch('/api/feishu/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: savedFeishu.version }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 409) {
        setFeishuAction(null);
        return feishuConflict();
      }
      const data = await res.json() as { ok?: boolean; message?: string };
      if (res.ok && data?.ok === true) feedback = typeof data.message === 'string' ? data.message : '测试卡片已发送';
      else if (typeof data?.message === 'string' && res.status < 500) feedback = data.message;
    } catch {
      // 断连时只读取最近的结果，不重发测试卡片。
    }
    await loadFeishu(undefined, feedback);
  }

  return (
    <div className="macos-window">
      {importText !== null && <WatchlistTransfer initialText={importText} products={filteredWatchlist}
        onClose={() => setImportText(null)}
        onUncertain={() => void forceSync()}
        onAdded={count => {
          setImportText(null);
          if (count > 0) {
            setWatchFilter('all');
            setWatchSearch('');
          }
          setResult(count > 0 ? `已添加 ${count} 件商品，首次采集将逐件进行。可单独刷新想优先查看的商品。`
            : '本批商品已在关注列表中，没有重复添加。');
          void forceSync();
        }} />}
      {productVerification && (
        <TaobaoVerificationDialog
          key={productVerification.token}
          token={productVerification.token}
          onDismiss={(message, recheck) => {
            setProductVerification(null);
            setResult(message);
            if (recheck) void forceSync();
          }}
          onCollected={product => {
            applyCollectedProduct(product, productVerification.clearInput);
            if (productVerification.clearInput) setUrl('');
            setProductVerification(null);
            setResult(product.message || '商品采集完成');
          }}
        />
      )}
      {/* 左侧 macOS 风格应用导航边栏 */}
      <aside className="macos-sidebar">
        <div className="sidebar-brand">
          <a
            href="/"
            onClick={e => {
              e.preventDefault();
              setActivePage('home');
            }}
            className="apple-title"
          >
            PricePulse
          </a>
          <span className="apple-subtitle">价格观察与国补雷达</span>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          <span className="sidebar-section-title">工作台</span>
          <button
            type="button"
            className={`sidebar-nav-btn ${activePage === 'home' ? 'active' : ''}`}
            onClick={() => setActivePage('home')}
          >
            <span className="nav-btn-label">商品监控</span>
            <span className="nav-btn-count">{products.length}</span>
          </button>

          <span className="sidebar-section-title">系统与集成</span>
          <button
            type="button"
            className={`sidebar-nav-btn ${activePage === 'sessions' ? 'active' : ''}`}
            onClick={() => setActivePage('sessions')}
          >
            <span className="nav-btn-label">平台账号</span>
            <i
              className={`apple-dot ${
                (jd.saved && !jd.readFailed) || (taobao.saved && !taobao.readFailed) ? 'green' : 'gray'
              }`}
            />
          </button>

          <button
            type="button"
            className={`sidebar-nav-btn ${activePage === 'feishu' ? 'active' : ''}`}
            onClick={() => setActivePage('feishu')}
          >
            <span className="nav-btn-label">飞书提醒</span>
            <i className={`apple-dot ${feishuEnabled ? 'green' : 'gray'}`} />
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-status-row">
            <span>列表同步</span>
            <span className="status-inline" title={syncedAt ? `上次同步成功于 ${syncedAt.toLocaleString('zh-CN')}` : undefined}>
              <i className={`apple-dot ${syncedAt && !listError ? 'green' : 'gray'}`} />
              {listError ? '同步失败' : syncedAt
                ? syncedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '等待同步'}
            </span>
          </div>
          <div className="sidebar-status-row">
            <span>京东</span>
            <span className="status-inline">
              <i className={`apple-dot ${jd.session?.state === 'logged_in' && !jd.readFailed ? 'green' : 'gray'}`} />
              {jd.status}
            </span>
          </div>
          <div className="sidebar-status-row">
            <span>淘宝 / 天猫</span>
            <span className="status-inline">
              <i className={`apple-dot ${taobao.saved && !taobao.readFailed ? 'green' : 'gray'}`} />
              {taobao.status}
            </span>
          </div>
          <div className="sidebar-status-row">
            <span>飞书通知</span>
            <span className="status-inline">
              <i className={`apple-dot ${feishuEnabled ? 'green' : 'gray'}`} />
              {feishuStatus}
            </span>
          </div>
        </div>
      </aside>

      {/* 右侧主视图区域 */}
      <div className="macos-content">
        <header className="content-header">
          <div className="header-titles">
            <h1>
              {activePage === 'home' && '商品价格监控'}
              {activePage === 'sessions' && '平台账号'}
              {activePage === 'feishu' && '飞书 Webhook 推送设置'}
            </h1>
            <p>
              {activePage === 'home' && '默认每小时错峰巡检，按同一规格的上次有效到手价计算涨跌。'}
              {activePage === 'sessions' && '登录凭据保存在部署设备上，服务端每 10 分钟尝试保活。'}
              {activePage === 'feishu' && '接收降价、目标价达标、商品无货和京东登录失效提醒'}
            </p>
          </div>
        </header>

        {/* 页面 1：主页（商品监控） */}
        {activePage === 'home' && (
          <main className="page-body">
            <section className="apple-search-bar">
              <form onSubmit={parse} className="apple-search-form">
                <input
                  id="product-url"
                  aria-label="商品链接或分享文案"
                  type="text"
                  required
                  readOnly={busy}
                  value={url}
                  onPaste={event => {
                    const text = event.clipboardData.getData('text/plain');
                    if (!changingProducts && (text.match(/https?:\/\//gi)?.length ?? 0) > 1 && /[\r\n]/.test(text)) {
                      event.preventDefault();
                      setImportText(text);
                    }
                  }}
                  onChange={event => setUrl(event.target.value)}
                  placeholder="粘贴京东、淘宝或天猫商品链接或分享文案"
                />
                <button type="submit" disabled={!canAddProduct} className="apple-btn-primary">
                  {busy ? '正在采集…' : '添加监控'}
                </button>
              </form>
              {result && (
                <div className="apple-notice">
                  <span role="status">{result}</span>
                  <button className="text-action" type="button" aria-label="关闭提示" onClick={() => setResult('')}>关闭</button>
                </div>
              )}
            </section>

            <section className={`apple-main-split ${products.length === 0 ? 'empty-list' : ''}`}>
              <aside id="watchlist" className="apple-surface sidebar-surface">
                <div className="surface-header">
                  <h2>关注列表</h2>
                  <span className="surface-count">
                    {filteredWatchlist.length} / {products.length} 件
                    <button type="button" className="text-action" disabled={changingProducts}
                      title="批量添加商品或导出当前列表的链接" onClick={() => setImportText('')}>导入导出</button>
                    <button type="button" className="text-action" disabled={listLoading} onClick={() => void sync()}
                      title="只同步已保存的记录，不会重新采集商品">
                      {listLoading ? '同步中…' : '同步列表'}
                    </button>
                  </span>
                </div>
                {listError && <div className="sync-error" role="alert">
                  {listError}{products.length > 0 && '，以下为上次同步的记录'}
                </div>}

                {/* 关注列表搜索框与降价状态筛选栏 */}
                {products.length > 0 && <div className="watchlist-toolbar">
                  <div className="watchlist-search-box">
                    <input
                      type="text"
                      value={watchSearch}
                      onChange={e => setWatchSearch(e.target.value)}
                      placeholder="搜索商品、规格、SKU 或详情链接"
                      aria-label="按商品、店铺、规格、SKU 或详情链接搜索"
                    />
                    {watchSearch && (
                      <button
                        type="button"
                        className="clear-search-btn"
                        onClick={() => setWatchSearch('')}
                      >
                        清空
                      </button>
                    )}
                  </div>

                  <div className="apple-segmented full-width" role="group" aria-label="按价格或监控状态筛选">
                    {filters.map(([filter, label]) => (
                      <button key={filter} type="button" aria-pressed={watchFilter === filter}
                        className={watchFilter === filter ? 'active' : ''} onClick={() => setWatchFilter(filter)}>
                        {label} {searchResults.filter(item => matchesFilter(item, filter)).length}
                      </button>
                    ))}
                  </div>
                </div>}

                {products.length === 0 ? (
                  <div className="apple-empty" role="status">
                    {listLoading ? '正在读取关注列表…' : listError ? '请稍后重新同步列表' : <>
                      <p>还没有监控商品</p>
                      <span>在上方粘贴商品链接，从首次采集开始记录价格。</span>
                    </>}
                  </div>
                ) : filteredWatchlist.length === 0 ? (
                  <div className="apple-empty" role="status">
                    {searchResults.length > 0 ? (
                      <>
                        <p>当前筛选下没有商品</p>
                        {watchSearch.trim() && <span>有 {searchResults.length} 件商品符合搜索词，均被当前筛选隐藏。</span>}
                        <div style={{ marginTop: '12px' }}>
                          <button type="button" className="apple-btn-secondary sm" onClick={() => setWatchFilter('all')}>
                            {watchSearch.trim() ? '查看全部匹配商品' : '查看全部商品'}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p>未找到匹配商品</p>
                        <span>{/https?:\/\//i.test(watchSearch)
                          ? '请使用商品详情页链接或 SKU 搜索，分享短链无法直接匹配。'
                          : '试试更短的关键词，或用空格分隔商品名和规格。'}</span>
                        <div style={{ marginTop: '12px' }}>
                          <button type="button" className="apple-btn-secondary sm" onClick={() => setWatchSearch('')}>清空搜索</button>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="apple-list">
                    {filteredWatchlist.map(item => (
                      <WatchlistRow
                        key={item.key}
                        item={item}
                        selected={selectedProduct?.key === item.key}
                        disabled={changingProducts}
                        action={productAction?.key === item.key ? productAction.kind : undefined}
                        onSelect={focusDetails => selectProduct(item.key, focusDetails)}
                        onRefresh={() => void refreshProduct(item)}
                        onToggle={() => void toggleMonitoring(item)}
                        onRemove={() => void removeProduct(item)}
                      />
                    ))}
                  </div>
                )}
              </aside>

              {selectedProduct && (
                <div ref={detailsRef} tabIndex={-1} className="apple-surface detail-surface"
                  role="region" aria-labelledby="product-title">
                  <div className="detail-top-bar">
                    <div className="detail-heading">
                      <div className="detail-caption">
                        <a className="back-to-list" href="#selected-watch-item">返回列表</a>
                        <span>{selectedProduct.platformLabel || selectedProduct.platform}</span>
                        <span className="sf-mono">
                          {selectedProduct.skuId ? `SKU ${selectedProduct.skuId}` : `商品 ID ${selectedProduct.id}`}
                        </span>
                        <span>{selectedProduct.shopName}</span>
                        {!selectedProduct.pausedAt && !selectedProduct.awaitingRefresh && !selectedProduct.lastCollectionError && (
                          <span className={selectedProduct.priceHistory.length === 0 ? 'status-text' : selectedProduct.inStock ? 'status-text green' : 'status-text red'}>
                            {selectedProduct.stockText}
                          </span>
                        )}
                      </div>
                      <h2 id="product-title">{selectedProduct.title}</h2>
                      <div className="detail-meta">
                        <span>{selectedProduct.spec}</span>
                        <span>{selectedProduct.priceHistory.length
                          ? `上次采集 ${new Date(selectedProduct.updatedAt).toLocaleString('zh-CN')}`
                          : selectedProduct.pausedAt ? '暂无采集记录' : '链接已保存，等待首次采集'}</span>
                        <MonitoringSettings key={selectedProduct.key + selectedProduct.createdAt} product={selectedProduct}
                          disabled={changingProducts} onSave={change => saveProductSetting(selectedProduct, change)} />
                        {!selectedProduct.pausedAt && (
                          <button type="button" className="text-action" disabled={changingProducts}
                            onClick={() => void toggleMonitoring(selectedProduct)}>暂停监控</button>
                        )}
                      </div>
                    </div>
                    <div className="detail-btns">
                      <button
                        type="button"
                        className="apple-btn-secondary"
                        disabled={changingProducts}
                        onClick={() => selectedProduct.pausedAt ? toggleMonitoring(selectedProduct) : refreshProduct(selectedProduct)}
                      >
                        {selectedProduct.pausedAt ? '恢复监控' :
                          productAction?.key === selectedProduct.key && productAction.kind === 'refresh' ? '刷新中…' : '刷新价格'}
                      </button>
                      <a
                        href={selectedProduct.canonicalUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="apple-btn-primary"
                      >
                        前往商品页
                      </a>
                    </div>
                  </div>
                  {selectedProduct.pausedAt ? (
                    <div className="apple-callout" role="status">
                      已于 {new Date(selectedProduct.pausedAt).toLocaleString('zh-CN')} 暂停巡检和提醒。
                      {selectedProduct.targetPrice != null && `保留目标价 ¥${formatPrice(selectedProduct.targetPrice)}。`}
                    </div>
                  ) : selectedProduct.lastCollectionError ? (
                    <p className="collection-error" role="status">
                      {selectedProduct.lastAutomaticCollectionAt && `${new Date(selectedProduct.lastAutomaticCollectionAt).toLocaleString('zh-CN')} · `}
                      自动巡检未成功 · {selectedProduct.lastCollectionError}
                      {selectedProduct.priceHistory.length > 0 && '。下方保留上次采集的价格。'}
                    </p>
                  ) : selectedProduct.awaitingRefresh && (
                    <div className="apple-callout" role="status">已恢复监控。当前显示暂停前的记录，可点击「刷新价格」或等待下次巡检。</div>
                  )}
                  {!selectedProduct.pausedAt && <PriceTarget key={selectedProduct.key + selectedProduct.createdAt}
                    product={selectedProduct} enabled={priceAlertsEnabled}
                    retryPending={Boolean(priceAlertsEnabled && selectedProduct.targetRetryVersion === savedFeishu?.version)}
                    disabled={changingProducts} onSave={targetPrice => saveProductSetting(selectedProduct, { targetPrice })}
                    onSettings={() => {
                      setActivePage('feishu');
                      window.scrollTo(0, 0);
                    }} />}
                  <ApplePriceDetail product={selectedProduct} />
                </div>
              )}

            </section>
          </main>
        )}

        {activePage === 'sessions' && (
          <main className="page-body sessions-rows">
            <AccountPanel account={jd} />
            <AccountPanel account={taobao} />
          </main>
        )}

        {/* 页面 3：飞书 Webhook 推送设置 */}
        {activePage === 'feishu' && (
          <main className="page-body">
            <section className="apple-surface settings-surface">
              <div className="surface-header">
                <div>
                  <h2>飞书群自定义机器人</h2>
                  <p>已保存的地址和密钥不会显示。留空保留原值，填写新值后保存即可替换。</p>
                </div>
                <span
                  className={`apple-badge ${feishuEnabled ? 'green' : 'neutral'}`}
                >
                  {feishuStatus}
                </span>
              </div>

              {!savedFeishu ? (
                <div className="settings-body" role="status">
                  <div className="apple-callout">{feishuMessage || '正在读取飞书设置…'}</div>
                  {feishuMessage && <div className="button-group">
                    <button type="button" className="apple-btn-secondary sm" disabled={feishuBusy} onClick={() => loadFeishu()}>
                      重新读取
                    </button>
                  </div>}
                </div>
              ) : (
              <form className="settings-body" onSubmit={saveFeishu} autoComplete="off">
                <FeishuPushStatus config={savedFeishu} />
                <div className="sms-grid-row">
                  <div className="apple-field">
                    <label htmlFor="feishu-url">Webhook 地址{savedFeishu.hasWebhook && ' · 已保存'}</label>
                    <input
                      id="feishu-url"
                      type="password"
                      autoComplete="new-password"
                      disabled={feishuLocked || feishuConfig.clearWebhook}
                      required={!savedFeishu.hasWebhook && !feishuConfig.clearSecret}
                      value={feishuConfig.webhookUrl ?? ''}
                      onChange={e => editFeishu({ webhookUrl: e.target.value })}
                      placeholder={feishuConfig.clearWebhook ? '保存后移除机器人' : savedFeishu.hasWebhook
                        ? '如需更换，请粘贴新地址' : 'https://open.feishu.cn/open-apis/bot/v2/hook/…'}
                    />
                  </div>

                  <div className="apple-field">
                    <label htmlFor="feishu-key">签名密钥{savedFeishu.hasSecret ? ' · 已保存' : '（选填）'}</label>
                    <input
                      id="feishu-key"
                      type="password"
                      autoComplete="new-password"
                      disabled={feishuLocked || feishuConfig.clearWebhook || feishuConfig.clearSecret}
                      value={feishuConfig.secret ?? ''}
                      onChange={e => editFeishu({ secret: e.target.value })}
                      placeholder={feishuConfig.clearWebhook || feishuConfig.clearSecret ? '保存后清除密钥' : savedFeishu.hasSecret
                        ? '如需更换，请粘贴新密钥' : '机器人开启签名校验时填写'}
                    />
                  </div>
                </div>

                {(savedFeishu.hasWebhook || savedFeishu.hasSecret) && (
                  <div className="button-group">
                    {savedFeishu.hasWebhook && <label className="status-inline">
                      <input type="checkbox" disabled={feishuLocked || Boolean(feishuConfig.webhookUrl || feishuConfig.secret)}
                        checked={Boolean(feishuConfig.clearWebhook)} onChange={e => editFeishu({ clearWebhook: e.target.checked })} />
                      移除机器人和密钥
                    </label>}
                    {savedFeishu.hasSecret && <label className="status-inline">
                      <input type="checkbox" disabled={feishuLocked || feishuConfig.clearWebhook || Boolean(feishuConfig.secret)}
                        checked={Boolean(feishuConfig.clearSecret && !feishuConfig.clearWebhook)}
                        onChange={e => editFeishu({ clearSecret: e.target.checked })} />
                      仅清除签名密钥
                    </label>}
                  </div>
                )}

                {savedFeishu.hasSecret && feishuConfig.webhookUrl?.trim() && !feishuConfig.secret?.trim() &&
                  !feishuConfig.clearSecret && (
                    <div className="apple-callout">新地址将沿用原密钥。如果新机器人未开启签名校验，请勾选「仅清除签名密钥」。</div>
                  )}

                <div className="apple-check-group">
                  <label className="apple-check-row">
                    <div>
                      <strong>启用自动推送</strong>
                      <p>关闭后保留机器人和提醒选项，仍可手动发送测试卡片。</p>
                    </div>
                    <input
                      type="checkbox"
                      disabled={feishuLocked || feishuConfig.clearWebhook}
                      checked={feishuConfig.enabled && !feishuConfig.clearWebhook}
                      onChange={e => editFeishu({ enabled: e.target.checked })}
                    />
                  </label>
                  <label className="apple-check-row">
                    <div>
                      <strong>降价与目标价提醒</strong>
                      <p>默认在有货到手价下降时提醒。商品的「巡检设置」可改为仅提醒新低。设置目标价后仅提醒达标，飞书明确拒收时会在巡检确认仍达标后补发一次。</p>
                    </div>
                    <input
                      type="checkbox"
                      disabled={feishuLocked || feishuConfig.clearWebhook}
                      checked={feishuConfig.notifyOnPriceDrop}
                      onChange={e => editFeishu({ notifyOnPriceDrop: e.target.checked })}
                    />
                  </label>
                  <label className="apple-check-row">
                    <div>
                      <strong>商品下架 / 无货提醒</strong>
                      <p>监控的规格从有货变为无货或下架时提醒。</p>
                    </div>
                    <input
                      type="checkbox"
                      disabled={feishuLocked || feishuConfig.clearWebhook}
                      checked={feishuConfig.notifyOnDelist}
                      onChange={e => editFeishu({ notifyOnDelist: e.target.checked })}
                    />
                  </label>
                  <label className="apple-check-row">
                    <div>
                      <strong>京东登录失效提醒</strong>
                      <p>确认京东登录已失效时，提醒你重新登录。</p>
                    </div>
                    <input
                      type="checkbox"
                      disabled={feishuLocked || feishuConfig.clearWebhook}
                      checked={feishuConfig.notifyOnSessionExpire}
                      onChange={e => editFeishu({ notifyOnSessionExpire: e.target.checked })}
                    />
                  </label>
                </div>

                <div className="button-group">
                  <button type="submit" className="apple-btn-primary sm" disabled={feishuLocked || !feishuDirty}>
                    {feishuAction === 'save' ? '保存中…' : feishuConfig.clearWebhook ? '确认移除机器人' : '保存飞书设置'}
                  </button>
                  <button
                    type="button"
                    className="apple-btn-secondary sm"
                    disabled={feishuLocked || feishuDirty || !savedFeishu.hasWebhook}
                    onClick={testFeishuPush}
                  >
                    {feishuAction === 'test' ? '发送中…' : '发送测试卡片'}
                  </button>
                  <button type="button" className="apple-btn-secondary sm" disabled={feishuBusy}
                    onClick={() => void loadFeishu()}>
                    {feishuAction === 'read' ? '读取中…' : feishuDirty ? '放弃草稿并重新读取' : '重新读取'}
                  </button>
                </div>

                {(feishuMessage || feishuDirty) && (
                  <div className="apple-callout" role={feishuStale ? 'alert' : 'status'}>
                    {feishuMessage || (feishuConfig.clearWebhook
                      ? '移除后将关闭自动推送。重新启用需要再次填写地址和密钥。'
                      : '更改尚未保存。保存或放弃草稿后可发送测试卡片。')}
                  </div>
                )}
              </form>
              )}
            </section>
          </main>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
