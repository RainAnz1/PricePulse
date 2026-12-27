import React, { useEffect, useRef, useState } from 'react';
import type { PlatformSessionInfo, RemoteBrowserFrame } from './accounts';

type RemotePoint = { x: number; y: number };
type RemotePointerEnd = ({ type: 'up' } & RemotePoint) | { type: 'cancel' };
type RemotePointerEvent = RemotePointerEnd | ({ type: 'down' } & RemotePoint) | { type: 'move'; points: RemotePoint[] };

export const verificationBase = '/api/products/verification';

export function browserInteractionId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
}

export function verificationHeaders(token: string) {
  return { 'X-PricePulse-Verification-Token': token };
}

interface RemotePointerInteraction {
  id: string;
  browserPointerId: number;
  start: RemotePoint;
  started: boolean;
  sending: boolean;
  moves: RemotePoint[];
  end?: RemotePointerEnd;
}

export function RemoteBrowserViewport({
  platform,
  initialFrame,
  onLoggedIn,
  onMessage,
  verificationToken,
  jdMobile = false,
}: {
  platform: 'jd' | 'taobao';
  initialFrame: RemoteBrowserFrame | null;
  onLoggedIn: (session: PlatformSessionInfo) => void;
  onMessage: (msg: string) => void;
  verificationToken?: string;
  jdMobile?: boolean;
}) {
  const [frame, setFrame] = useState<RemoteBrowserFrame | null>(initialFrame);
  const [loading, setLoading] = useState(false);
  const [frameError, setFrameError] = useState(initialFrame?.screenshot ? undefined : initialFrame?.message);
  const [textInput, setTextInput] = useState('');
  const pointerRef = useRef<RemotePointerInteraction | null>(null);
  const lastPointerEndRef = useRef(0);
  const actionBusyRef = useRef(false);
  const actionVersion = useRef(0);
  const frameBusyRef = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const frameIdRef = useRef<number | undefined>(undefined);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const base = verificationToken ? verificationBase : `/api/sessions/${platform}/remote`;

  const vw = frame?.viewport?.width || 1280;
  const vh = frame?.viewport?.height || 800;
  const frameReady = Boolean(frame?.screenshot && !frameError);

  useEffect(() => {
    if (initialFrame?.screenshot) {
      setFrame(initialFrame);
      setFrameError(undefined);
    }
  }, [initialFrame]);

  async function readFrame(response: Response): Promise<RemoteBrowserFrame & PlatformSessionInfo> {
    if (response.status >= 500) throw new Error('服务端暂时无法启动实时画面，请稍后重试');
    const data = await response.json().catch(() => null) as (RemoteBrowserFrame & PlatformSessionInfo) | null;
    if (!response.ok || !data || typeof data.state !== 'string') throw new Error(data?.message || '无法获取实时画面');
    return data;
  }

  async function initRemote(resetToLogin = false) {
    const controller = lifetime.current;
    if (!controller || pointerRef.current || actionBusyRef.current) return;
    setLoading(true);
    actionBusyRef.current = true;
    actionVersion.current++;
    try {
      const res = await fetch(verificationToken ? `${base}/frame` : `${base}/start`, verificationToken ? {
        headers: verificationHeaders(verificationToken),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      } : {
        method: 'POST',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepCurrent: !resetToLogin, ...(platform === 'jd' ? { jdMobile } : {}) }),
      });
      const data = await readFrame(res);
      if (controller.signal.aborted) return;
      if (data.state === 'ready') {
        setFrame(null);
        setFrameError('已返回商品页，请点击「确定」继续采集');
        return;
      }
      if (data.state === 'logged_in') {
        onLoggedIn(data);
        return;
      }
      setFrame(data);
      frameIdRef.current = data.frameId;
      setFrameError(data.screenshot ? undefined : data.message);
      if (data.message) onMessage(data.message);
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : '无法连接云端实时浏览器画面';
      setFrameError(message);
      onMessage(message);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        actionBusyRef.current = false;
      }
    }
  }

  useEffect(() => {
    let lastPoll = 0;
    const controller = new AbortController();
    lifetime.current = controller;
    queueMicrotask(() => {
      if (!controller.signal.aborted && !frame?.screenshot) void initRemote(false);
    });
    const timer = window.setInterval(async () => {
      if (document.hidden || controller.signal.aborted) return;
      const now = Date.now();
      const interacting = pointerRef.current || now - lastPointerEndRef.current < 500;
      const interval = verificationToken ? (interacting ? 40 : 850) : (interacting ? 140 : 1350);
      if (actionBusyRef.current || frameBusyRef.current || now - lastPoll < interval) return;
      lastPoll = now;
      frameBusyRef.current = true;
      // A poll may finish after a newer action has already returned its frame.
      const version = actionVersion.current;
      const stale = () => controller.signal.aborted || version !== actionVersion.current;
      try {
        const after = frameIdRef.current === undefined ? '' : `?after=${frameIdRef.current}`;
        const res = await fetch(`${base}/frame${after}`, {
          headers: verificationToken ? verificationHeaders(verificationToken) : undefined,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (stale()) return;
        if (verificationToken && [403, 410].includes(res.status)) {
          window.clearInterval(timer);
          setFrame(null);
          setFrameError('验证已结束，请取消后重新采集商品');
          return;
        }
        const data = await readFrame(res);
        if (stale()) return;
        if (data.state === 'unchanged') {
          setFrameError(undefined);
          return;
        }
        if (data.state === 'ready') {
          setFrame(null);
          setFrameError('已返回商品页，请点击「确定」继续采集');
          return;
        }
        if (data.state === 'logged_in') {
          onLoggedIn(data);
          return;
        }
        setFrameError(data.screenshot ? undefined : data.message || '暂时无法获取实时画面');
        if (data.screenshot) {
          frameIdRef.current = data.frameId;
          setFrame(data);
        }
      } catch (error) {
        // Retain the last frame while the connection recovers.
        if (!stale()) {
          setFrameError(error instanceof Error ? error.message : '暂时无法获取实时画面');
        }
      } finally {
        frameBusyRef.current = false;
      }
    }, verificationToken ? 50 : 140);
    return () => {
      controller.abort();
      lifetime.current = null;
      actionBusyRef.current = false;
      window.clearInterval(timer);
      const pointer = pointerRef.current;
      if (pointer && !pointer.end) {
        pointer.end = { type: 'cancel' };
        void flushPointer(pointer);
      }
    };
  }, [platform, verificationToken, jdMobile]);

  async function sendRemoteAction(payload: Record<string, unknown>) {
    const controller = lifetime.current;
    if (!controller || actionBusyRef.current || (!frameReady && payload.type !== 'reload')) return;
    if (pointerRef.current) {
      onMessage('上一次点击还在同步，请稍后再试');
      return;
    }
    actionBusyRef.current = true;
    actionVersion.current++;
    setLoading(true);
    try {
      const res = await fetch(`/api/sessions/${platform}/remote/action`, {
        method: 'POST',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await readFrame(res);
      if (controller.signal.aborted) return;
      if (payload.type === 'type') setTextInput(previous => previous === payload.text ? '' : previous);
      if (data.state === 'logged_in') {
        onLoggedIn(data);
        return;
      }
      setFrameError(data.screenshot ? undefined : data.message || '暂时无法获取实时画面');
      if (data.screenshot) setFrame(data);
    } catch (error) {
      if (!controller.signal.aborted) setFrameError(error instanceof Error ? error.message : '实时操作失败，请重试');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        actionBusyRef.current = false;
      }
    }
  }

  function clientToVirtual(clientX: number, clientY: number): { x: number; y: number } {
    const el = imgRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return {
      x: Math.round(rx * vw),
      y: Math.round(ry * vh),
    };
  }

  async function sendPointer(id: string, event: RemotePointerEvent) {
    const response = await fetch(`${base}/pointer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(verificationToken ? verificationHeaders(verificationToken) : {}),
      },
      body: JSON.stringify({ id, ...event }),
      keepalive: event.type === 'cancel' || event.type === 'up',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({})) as { message?: string };
      throw new Error(data.message || '鼠标连线失败，请重新按下');
    }
  }

  async function flushPointer(pointer: RemotePointerInteraction) {
    if (pointer.sending) return;
    pointer.sending = true;
    try {
      if (!pointer.started) {
        await sendPointer(pointer.id, { type: 'down', ...pointer.start });
        pointer.started = true;
      }
      while (pointer.end?.type !== 'cancel' && pointer.moves.length > 0) {
        await sendPointer(pointer.id, { type: 'move', points: pointer.moves.splice(0, 24) });
      }
      if (pointer.end) {
        await sendPointer(pointer.id, pointer.end);
        lastPointerEndRef.current = Date.now();
        if (pointerRef.current === pointer) pointerRef.current = null;
      }
    } catch (error) {
      if (pointerRef.current === pointer) pointerRef.current = null;
      void sendPointer(pointer.id, { type: 'cancel' }).catch(() => {});
      if (lifetime.current) onMessage(error instanceof Error ? error.message : '鼠标操作中断，请重试');
    } finally {
      pointer.sending = false;
    }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!frameReady || actionBusyRef.current || pointerRef.current || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const id = browserInteractionId();
    const pointer: RemotePointerInteraction = {
      id,
      browserPointerId: e.pointerId,
      start: clientToVirtual(e.clientX, e.clientY),
      started: false,
      sending: false,
      moves: [],
    };
    pointerRef.current = pointer;
    void flushPointer(pointer);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const pointer = pointerRef.current;
    if (!pointer || pointer.browserPointerId !== e.pointerId || pointer.end) return;
    const samples = e.nativeEvent.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [e]) {
      pointer.moves.push(clientToVirtual(sample.clientX, sample.clientY));
    }
    if (pointer.moves.length > 256) {
      pointer.end = { type: 'cancel' };
      onMessage('远程操作延迟过高，本次拖动已中止，请重试');
    }
    void flushPointer(pointer);
  }

  function finishPointer(e: React.PointerEvent<HTMLDivElement>, type: 'up' | 'cancel') {
    const pointer = pointerRef.current;
    if (!pointer || pointer.browserPointerId !== e.pointerId || pointer.end) return;
    pointer.end = type === 'up' ? { type, ...clientToVirtual(e.clientX, e.clientY) } : { type };
    void flushPointer(pointer);
  }

  function handleSendText(e: React.FormEvent) {
    e.preventDefault();
    if (!textInput) return;
    void sendRemoteAction({ type: 'type', text: textInput });
  }

  return (
    <div className="remote-browser-box">
      <div className="remote-browser-toolbar">
        <div className="remote-url-pill" title={frame?.url || ''}>
          <span className={frameReady ? 'remote-live-dot' : 'apple-dot gray'} />
          <span className="sf-mono">{frame?.url || (frameError && !loading ? '实时画面暂不可用' : '正在连接云端浏览器画面…')}</span>
        </div>
        {!verificationToken && <div className="remote-tool-btns">
          <button
            type="button"
            className="apple-btn-secondary sm"
            disabled={loading || !frameReady}
            onClick={() => void sendRemoteAction({ type: 'scroll', deltaY: -260 })}
          >
            上滚
          </button>
          <button
            type="button"
            className="apple-btn-secondary sm"
            disabled={loading || !frameReady}
            onClick={() => void sendRemoteAction({ type: 'scroll', deltaY: 260 })}
          >
            下滚
          </button>
          <button
            type="button"
            className="apple-btn-secondary sm"
            disabled={loading}
            onClick={() => void sendRemoteAction({ type: 'reload' })}
          >
            刷新网页
          </button>
          <button
            type="button"
            className="apple-btn-secondary sm"
            disabled={loading}
            onClick={() => void initRemote(true)}
          >
            重置回登录页
          </button>
        </div>}
      </div>

      {!verificationToken && <form className="remote-input-bar" onSubmit={handleSendText}>
        <input
          type="text"
          value={textInput}
          onChange={e => setTextInput(e.target.value)}
          autoComplete="off"
          aria-label="要填入登录页的文字"
          placeholder="先点击画面中的输入框，再输入文字"
        />
        <button type="submit" className="apple-btn-primary sm" disabled={loading || !frameReady || !textInput}>
          填入文字
        </button>
        <button
          type="button"
          className="apple-btn-secondary sm"
          disabled={loading || !frameReady}
          onClick={() => void sendRemoteAction({ type: 'key', key: 'Backspace' })}
        >
          退格
        </button>
        <button
          type="button"
          className="apple-btn-secondary sm"
          disabled={loading || !frameReady}
          onClick={() => void sendRemoteAction({ type: 'key', key: 'Enter' })}
        >
          回车
        </button>
      </form>}

      <div className="remote-tip-row">
        {verificationToken ? <span>在画面中按淘宝提示完成验证，再点击「确定」。</span> : <span>
          在下方画面中按平台提示完成登录和验证。登录成功后会自动保存凭据。
        </span>}
        {loading && <span className="remote-sync-tag">正在同步云端操作…</span>}
      </div>

      {frame?.screenshot && frameError && (
        <div className="status-text red" role="status">{frameError}，当前显示上次画面。</div>
      )}
      <div
        className="remote-stage-wrap"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={e => finishPointer(e, 'up')}
        onPointerCancel={e => finishPointer(e, 'cancel')}
        onLostPointerCapture={e => finishPointer(e, 'cancel')}
      >
        {frame?.screenshot ? (
          <img
            ref={imgRef}
            src={frame.screenshot}
            alt="云端实时浏览器验证画面"
            className="remote-stage-img"
            draggable={false}
          />
        ) : (
          <div className="remote-stage-empty">
            {loading ? '正在加载服务端 Chromium 实时画面…' : frameError || '正在获取实时画面…'}
          </div>
        )}
      </div>
    </div>
  );
}
