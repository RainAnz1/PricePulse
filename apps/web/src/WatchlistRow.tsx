import { formatPrice, formatSampleTime, isAtHistoricLow, isAtTarget, priceChange } from './watchlist';
import type { MonitoredProduct, ProductAction } from './watchlist';

interface WatchlistRowProps {
  item: MonitoredProduct;
  selected: boolean;
  disabled: boolean;
  action?: ProductAction;
  onSelect: (focusDetails: boolean) => void;
  onRefresh: () => void;
  onToggle: () => void;
  onRemove: () => void;
}

const shortTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format;

export function WatchlistRow({ item, selected, disabled, action, onSelect, onRefresh, onToggle, onRemove }: WatchlistRowProps) {
  const change = priceChange(item);
  const hasSample = item.priceHistory.length > 0;
  const stale = Boolean(item.pausedAt || item.lastCollectionError || item.awaitingRefresh);
  const platform = item.platformLabel || item.platform;
  const spec = item.skuId ? `${item.spec} · SKU ${item.skuId}` : item.spec;
  const lastTime = hasSample ? Date.parse(item.priceHistory[item.priceHistory.length - 1].timestamp) : null;

  return (
    <div className={`apple-list-item ${selected ? 'active' : ''}`}>
      <button type="button" className="item-select" id={selected ? 'selected-watch-item' : undefined}
        onClick={event => onSelect(event.detail === 0)} aria-pressed={selected}>
        <span className="item-tags">
          <span className="platform-text">{platform}</span>
          {item.pausedAt ? <span className="apple-badge neutral">已暂停</span> : item.lastCollectionError
            ? <span className="status-text red" title={item.lastCollectionError}>巡检失败</span>
            : item.awaitingRefresh ? <span className="apple-badge neutral">待更新</span>
            : <span className={!hasSample ? 'status-text' : item.inStock ? 'status-text green' : 'status-text red'}>{item.stockText}</span>}
          {change != null && change < 0 && <span className="apple-badge green">降 ¥{formatPrice(-change)}</span>}
          {change != null && change > 0 && <span className="status-text red">涨 ¥{formatPrice(change)}</span>}
          {isAtTarget(item) && <span className="apple-badge blue">已达标</span>}
          {isAtHistoricLow(item) && <span className="apple-badge neutral">史低</span>}
        </span>
        <span className="item-row-top">
          {item.imageUrl
            ? <img src={item.imageUrl} alt="" className="item-thumb" loading="lazy" />
            : <span className="item-thumb placeholder">{platform}</span>}
          <span className="item-info">
            <strong className="item-title" title={item.title}>{item.title}</strong>
            <span className="item-sub" title={spec}>{spec} · {item.shopName}</span>
          </span>
          <span className="item-price-box">
            <strong className="sf-mono item-final">
              {item.finalPrice != null ? `¥${formatPrice(item.finalPrice)}` : hasSample ? `¥${formatPrice(item.pagePrice)}` : '待采集'}
            </strong>
            {hasSample && (stale || item.finalPrice == null || !item.inStock) ? (
              <span className="item-origin">{stale && '上次'}{!item.inStock ? '无货时报价' : item.finalPrice == null ? '参考价' : '到手价'}</span>
            ) : item.finalPrice != null && item.pagePrice > item.finalPrice && (
              <del className="sf-mono item-origin">¥{formatPrice(item.pagePrice)}</del>
            )}
            {!stale && item.inStock && item.hasSubsidy && item.subsidyDiscount > 0 &&
              <span className="item-subsidy-pill">国补 -¥{formatPrice(item.subsidyDiscount)}</span>}
          </span>
        </span>
      </button>
      <div className="item-row-bottom">
        <span className="item-time" title={lastTime != null ? formatSampleTime(lastTime) : undefined}>
          {lastTime != null ? `采集于 ${shortTime(lastTime)}` : item.pausedAt ? '暂无记录' : '等待巡检'}
        </span>
        <div className="item-actions">
          {!item.pausedAt && <button type="button" disabled={disabled} onClick={onRefresh}>{action === 'refresh' ? '刷新中…' : '刷新'}</button>}
          <button type="button" disabled={disabled} onClick={onToggle} title={item.pausedAt ? '恢复巡检和提醒' : '暂停巡检和提醒，保留历史'}>
            {action === 'monitoring' ? '保存中…' : item.pausedAt ? '恢复监控' : '暂停'}
          </button>
          <button type="button" className="danger-text" disabled={disabled} onClick={onRemove}>
            {action === 'remove' ? '移除中…' : '移除'}
          </button>
        </div>
      </div>
    </div>
  );
}
