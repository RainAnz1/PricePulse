import React, { useState } from 'react';
import { currentOffer, formatPrice } from './watchlist';
import type { MonitoredProduct } from './watchlist';

interface PriceTargetProps {
  product: MonitoredProduct;
  enabled: boolean | null;
  retryPending: boolean;
  disabled: boolean;
  onSave: (target: number | null) => Promise<void>;
  onSettings: () => void;
}

export function PriceTarget({ product, enabled, retryPending, disabled, onSave, onSettings }: PriceTargetProps) {
  const [editing, setEditing] = useState<{ original?: number } | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const price = currentOffer(product);
  const target = product.targetPrice;
  const changed = editing !== null && editing.original !== target;

  async function save(value: number | null) {
    if (changed || disabled) return;
    setError('');
    try {
      await onSave(value);
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '目标价保存失败，请重试');
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(draft.trim()) || Number(draft) <= 0) {
      setError('请输入大于 0 的金额，最多 8 位整数和 2 位小数');
      return;
    }
    void save(Number(draft));
  }

  return (
    <div className="price-target">
      {editing ? (
        <form onSubmit={submit} onKeyDown={event => {
          if (event.key === 'Escape' && !disabled) setEditing(null);
        }}>
          <div className="target-actions">
            <label htmlFor="target-price">目标到手价 ¥</label>
            <input id="target-price" inputMode="decimal" autoFocus value={draft} placeholder="0.00"
              disabled={disabled} onChange={event => { setDraft(event.target.value); setError(''); }}
              aria-describedby="target-help" aria-invalid={Boolean(error)} />
            <button type="submit" className="apple-btn-primary sm" disabled={disabled || changed}>保存</button>
            <button type="button" className="text-action" disabled={disabled} onClick={() => setEditing(null)}>取消</button>
            {target != null && (
              <button type="button" className="text-action danger-text" disabled={disabled || changed} onClick={() => void save(null)}>清除目标价</button>
            )}
          </div>
          <span id="target-help">有货且到手价达到或低于目标时提醒一次。保存时已达标的价格不会补发，清除目标后恢复{product.onlyNewLow ? '仅新低' : '普通降价'}提醒。</span>
          {changed ? (
            <span role="alert">
              {target == null ? '目标价已清除。' : `当前目标价已变为 ¥${formatPrice(target)}。`}
              <button type="button" className="text-action" disabled={disabled} onClick={() => {
                setEditing({ original: target });
                setError('');
              }}>保留草稿继续编辑</button>
            </span>
          ) : error && <span role="alert" className="status-text red">{error}</span>}
        </form>
      ) : (
        <div className="target-actions">
          {target != null && <>
            <strong>目标价 ¥{formatPrice(target)}</strong>
            {price == null ? <span>待确认</span> : price <= target
              ? <span className="status-text green">已达标</span>
              : <span>还差 ¥{formatPrice(price - target)}</span>}
          </>}
          <button type="button" className="text-action" disabled={disabled} onClick={() => {
            setDraft(target?.toFixed(2) ?? '');
            setError('');
            setEditing({ original: target });
          }}>{target != null ? '修改目标价' : '设置目标价'}</button>
        </div>
      )}
      {retryPending && !editing && target != null && (
        <span>飞书未接受上次提醒。下次自动巡检确认仍达标时会补发一次。</span>
      )}
      {!enabled && (editing || target != null) && (
        <span>{enabled === null ? '尚未确认飞书提醒状态。' : '当前仅在页面显示。'}
          {!editing && <button type="button" className="text-action" onClick={onSettings}>
            {enabled === null ? '检查飞书设置' : '设置飞书提醒'}
          </button>}
        </span>
      )}
    </div>
  );
}
