import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { exportWatchlistLinks } from './exports';
import type { MonitoredProduct } from './watchlist';

function WatchDialog({ title, busy, close, children }: {
  title: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="product-verification-dialog watch-dialog" aria-labelledby="watch-dialog-title"
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <h2 id="watch-dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

export interface MonitoringPreferences {
  intervalHours: number;
  onlyNewLow: boolean;
  expectedIntervalHours: number;
  expectedOnlyNewLow: boolean;
}

export function MonitoringSettings({ product, disabled, onSave }: {
  product: MonitoredProduct;
  disabled: boolean;
  onSave: (changes: MonitoringPreferences) => Promise<void>;
}) {
  const [draft, setDraft] = useState<MonitoringPreferences | null>(null);
  const [error, setError] = useState('');
  const intervalHours = product.intervalHours ?? 1;
  const onlyNewLow = product.onlyNewLow ?? false;
  const stale = draft && (draft.expectedIntervalHours !== intervalHours || draft.expectedOnlyNewLow !== onlyNewLow);
  const changed = draft && (draft.intervalHours !== intervalHours || draft.onlyNewLow !== onlyNewLow);

  async function save() {
    if (disabled || !draft || stale || !changed) return;
    try {
      await onSave(draft);
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '巡检设置保存失败');
    }
  }

  return <>
    <button type="button" className="text-action" disabled={disabled} onClick={() => {
      setError('');
      setDraft({ intervalHours, onlyNewLow, expectedIntervalHours: intervalHours, expectedOnlyNewLow: onlyNewLow });
    }}>
      巡检设置{intervalHours > 1 && ` · 每 ${intervalHours} 小时`}{onlyNewLow && product.targetPrice == null && ' · 仅新低'}
    </button>
    {draft && <WatchDialog title="巡检设置" busy={disabled} close={() => setDraft(null)}>
      <p>{product.title} · {product.skuId ? `SKU ${product.skuId}` : product.spec}</p>
      <div className="apple-field">
        <label htmlFor="watch-interval">自动巡检间隔</label>
        <select id="watch-interval" disabled={disabled} value={draft.intervalHours}
          onChange={e => setDraft({ ...draft, intervalHours: Number(e.target.value) })}>
          {[1, 3, 6, 12, 24].map(value => <option key={value} value={value}>
            {value === 1 ? '每小时（默认）' : `每 ${value} 小时`}
          </option>)}
        </select>
        <p>从最近一次采集或自动尝试起算。{product.pausedAt ? '保存后仍保持暂停。' : '首次采集仍按队列进行。'}</p>
      </div>
      <label className="apple-check-row apple-check-group">
        <span>
          <strong>仅在创历史新低时提醒</strong>
          <span>有货到手价低于该规格监控以来的最低价时发送。首次报价和持平不提醒。</span>
        </span>
        <input type="checkbox" checked={draft.onlyNewLow} disabled={disabled}
          onChange={e => setDraft({ ...draft, onlyNewLow: e.target.checked })} />
      </label>
      <p>{product.targetPrice != null ? '当前以目标价提醒为准，清除目标价后启用这里的降价规则。' :
        '使用飞书的「降价与目标价提醒」开关。无货提醒独立生效。'}</p>
      {stale ? <p role="alert">其他页面已修改巡检设置，请关闭后重新打开核对。</p>
        : error && <p role="alert">{error}</p>}
      <div className="product-verification-actions">
        <button type="button" className="apple-btn-secondary sm" onClick={() => setDraft(null)} disabled={disabled}>取消</button>
        <button type="button" className="apple-btn-primary sm" onClick={() => void save()}
          disabled={disabled || Boolean(stale) || !changed}>{disabled ? '保存中…' : '保存'}</button>
      </div>
    </WatchDialog>}
  </>;
}

interface ImportRow {
  line: number;
  status: 'ready' | 'duplicate' | 'invalid';
  identity?: { canonicalUrl: string; platform: 'jd' | 'taobao'; id: string; skuId?: string; isTmall?: boolean };
  message?: string;
}

export function WatchlistTransfer({ initialText, products, onClose, onAdded, onUncertain }: {
  initialText: string;
  products: MonitoredProduct[];
  onClose: () => void;
  onAdded: (count: number) => void;
  onUncertain: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [preview, setPreview] = useState<ImportRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = preview?.filter(row => row.status === 'ready') ?? [];
  const duplicates = preview?.filter(row => row.status === 'duplicate').length ?? 0;

  async function submit() {
    if (busy) return;
    const confirm = preview !== null;
    // Only send the exact items approved in the preview. A duplicate removed elsewhere stays removed.
    const input = confirm ? ready.map(row => row.identity!.canonicalUrl).join('\n') : text;
    if (!input.trim()) return;
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/products/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: input, confirm }), signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => null) as { rows?: ImportRow[]; added?: number; message?: string } | null;
      if (res.status === 413) return setError('内容过长，请分批粘贴或移除分享文案。');
      if (!res.ok && res.status < 500 && data?.message) return setError(data.message);
      if (!res.ok || !Array.isArray(data?.rows) || typeof data.added !== 'number' ||
          data.rows.some(row => row.status === 'ready' && !row.identity?.canonicalUrl)) throw new Error();
      if (confirm) onAdded(data.added);
      else setPreview(data.rows);
    } catch {
      if (confirm) {
        setPreview(null);
        onUncertain();
      }
      setError(confirm ? '未能确认保存结果，正在同步列表。请重新预览，已添加的商品会自动跳过。' :
        '无法预览链接，请检查连接后重试。');
    } finally {
      setBusy(false);
    }
  }

  return <WatchDialog title="导入与导出商品链接" busy={busy} close={onClose}>
    {preview ? <>
      <p role="status">可添加 {ready.length} 件 · 重复 {duplicates} 件 · 无效 {preview.length - ready.length - duplicates} 行</p>
      <div className="import-rows" tabIndex={0} role="region" aria-label="链接预览">
        {preview.map(({ line, identity, message, status }) => (
          <div key={line}>
            <span>第 {line} 行</span>
            <span>{identity && <>{identity.platform === 'jd' ? '京东' : identity.isTmall ? '天猫' : '淘宝'} {identity.id}
              {identity.skuId && identity.platform !== 'jd' && ` · SKU ${identity.skuId}`}</>}
              {message && <span className={status === 'invalid' ? 'status-text red' : ''}> {message}</span>}
            </span>
          </div>
        ))}
      </div>
      <p>只添加有效的新规格。首次采集将排队进行，每分钟最多一件。已有商品、暂停状态和历史保持不变。</p>
    </> : <>
      <div className="apple-field">
        <label htmlFor="import-links">每行一条商品详情链接，最多 50 行。分享短链请单独添加。</label>
        <textarea id="import-links" rows={6} value={text} disabled={busy} spellCheck={false} placeholder="粘贴京东、淘宝或天猫商品详情页链接"
          onChange={event => { setText(event.target.value); setError(''); }} />
      </div>
      {products.length > 0 && <div>
        <button type="button" disabled={busy} className="text-action" onClick={() => {
          try { setError(''); exportWatchlistLinks(products); }
          catch (err) { setError(err instanceof Error ? err.message : '链接导出失败'); }
        }}>导出当前列表的 {products.length} 条链接（TXT）</button>
        <p>按当前搜索和筛选结果导出，仅含标准链接，不含历史、设置或账号信息。{products.length > 50 && '再次导入时请按每批 50 行拆分。'}</p>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="product-verification-actions">
      {preview && <button type="button" className="text-action" disabled={busy}
        onClick={() => { setPreview(null); setError(''); }}>返回编辑</button>}
      <button type="button" className="apple-btn-secondary sm" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className="apple-btn-primary sm" onClick={() => void submit()}
        disabled={busy || (preview ? ready.length === 0 : !text.trim())}>
        {busy ? '处理中…' : preview ? `添加 ${ready.length} 件` : '预览链接'}
      </button>
    </div>
  </WatchDialog>;
}
