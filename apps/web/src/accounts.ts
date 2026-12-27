import { useEffect, useRef, useState } from 'react';

type Platform = 'jd' | 'taobao';
type LoginMethod = 'qrcode' | 'sms' | 'remote' | 'mobile';
type AccountAction = 'status' | 'keepalive' | 'logout' | 'qrcode/start' | 'qrcode/status' | 'sms/send' | 'sms/login';

export interface PlatformSessionInfo {
  state: string;
  nickname?: string;
  pin?: string;
  updatedAt?: string;
  lastKeepAliveAt?: string;
  keepAliveCount?: number;
  cookieCount?: number;
  mobileLoginReady?: boolean;
  canClearSession?: boolean;
  message: string;
}

export interface RemoteBrowserFrame {
  state: string;
  frameId?: number;
  url?: string;
  title?: string;
  screenshot?: string;
  viewport?: { width: number; height: number };
  message?: string;
}

type AccountResponse = PlatformSessionInfo & RemoteBrowserFrame & {
  qrImage?: string;
  countdown?: number;
};

const sessionStates = ['logged_in', 'login_required', 'unverified'];
const pollingStates = ['qr_ready', 'qr_waiting', 'qr_scanned'];

async function accountRequest(platform: Platform, action: AccountAction, signal: AbortSignal, body?: { mobile: string; code?: string }) {
  const timeout = action === 'status' ? (platform === 'jd' ? 18000 : 10000)
    : action === 'keepalive' || action === 'logout' ? 18000 : 55000;
  const deadline = AbortSignal.timeout(timeout);
  const read = action === 'status' || action === 'qrcode/status';
  let response: Response;
  let data: AccountResponse | null;
  try {
    response = await fetch(`/api/sessions/${platform}/${action}`, {
      method: read ? 'GET' : 'POST',
      signal: AbortSignal.any([signal, deadline]),
      cache: 'no-store',
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    data = await response.json().catch(() => null);
  } catch {
    throw new Error(deadline.aborted ? '请求超时，请稍后检查账号状态' : '暂时无法连接 PricePulse 服务，请稍后重试');
  }
  if (!response.ok) {
    throw new Error(typeof data?.message === 'string' && data.message !== 'Internal server error'
      ? data.message : `账号请求失败（HTTP ${response.status}）`);
  }
  if (!data || typeof data.state !== 'string' || typeof data.message !== 'string') {
    throw new Error('服务器返回了无法识别的账号状态');
  }
  return data;
}

export function usePlatformAccount(platform: Platform, visible: boolean) {
  const jd = platform === 'jd';
  const name = jd ? '京东' : '淘宝';
  const [session, setSession] = useState<PlatformSessionInfo | null>(null);
  const [uncertain, setUncertain] = useState('');
  const readFailed = Boolean(uncertain);
  const [message, setMessage] = useState('正在读取账号状态…');
  const [expanded, setExpanded] = useState(false);
  const [method, setMethod] = useState<LoginMethod>('qrcode');
  const [qr, setQr] = useState<AccountResponse | null>(null);
  const [frame, setFrame] = useState<RemoteBrowserFrame | null>(null);
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [resendAt, setResendAt] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState<AccountAction | null>(null);
  const request = useRef<AbortController | null>(null);
  const saved = session?.state === 'logged_in' || Boolean(session?.cookieCount || session?.mobileLoginReady);
  const status = uncertain || (!session ? '读取中'
    : session.state === 'logged_in' ? (jd ? '已登录' : '凭据已保存')
    : session.mobileLoginReady ? '手机版已保存'
    : session.state === 'unverified' ? '待复核' : '未登录');

  function acceptSession(next: PlatformSessionInfo) {
    setSession(next);
    setMessage(next.message);
    setUncertain('');
    setQr(null);
    setFrame(null);
    setMethod('qrcode');
    setExpanded(next.state === 'login_required');
    if (next.state === 'logged_in') {
      setMobile('');
      setCode('');
    }
  }

  function acceptLoginStep(data: AccountResponse) {
    if (data.state === 'logged_in') {
      acceptSession(data);
    } else if (data.state === 'verify_required') {
      setQr(null);
      setFrame(data);
      setMethod('remote');
      setMessage(data.message);
    } else {
      throw new Error(data.message || '请重新检查登录状态');
    }
  }

  async function run(action: Exclude<AccountAction, 'qrcode/status'>) {
    const sms = action === 'sms/send' || action === 'sms/login';
    const phone = mobile.trim();
    if (sms && !/^1[3-9]\d{9}$/.test(phone)) {
      setMessage('请输入有效的 11 位手机号码');
      return;
    }
    if (action === 'sms/login' && !(jd ? /^\d{6}$/ : /^\d{4,6}$/).test(code.trim())) {
      setMessage(jd ? '请输入 6 位数字短信验证码' : '请输入 4 至 6 位数字短信验证码');
      return;
    }
    if (action === 'logout' && !window.confirm(`退出${name}账号并清除服务端登录凭据？\n已监控的商品和价格历史会保留。`)) return;

    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(action);
    if (action === 'qrcode/start') {
      setQr(null);
      setMessage('正在获取登录二维码…');
    }
    try {
      const body = sms ? { mobile: phone, ...(action === 'sms/login' && { code: code.trim() }) } : undefined;
      const data = await accountRequest(platform, action, controller.signal, body);
      if (controller.signal.aborted) return;
      if (action === 'status' || action === 'keepalive' || action === 'logout') {
        if (!sessionStates.includes(data.state) || (action === 'logout' && data.state !== 'login_required')) {
          throw new Error('未能确认操作结果，请重新检查账号状态');
        }
        if (action !== 'logout' && expanded && method === 'sms') {
          // A manual status check must not discard an SMS login in progress.
          setSession(data);
          setUncertain('');
          setMessage(data.message);
          return;
        }
        if (action === 'logout') {
          setCode('');
          setMobile('');
        }
        acceptSession(data);
      } else if (action === 'qrcode/start' && data.state === 'qr_ready' && data.qrImage) {
        setQr(data);
        setMessage(data.message);
      } else if (action === 'sms/send' && data.state === 'sms_sent') {
        const seconds = data.countdown || 60;
        setResendAt(Date.now() + seconds * 1000);
        setRemaining(seconds);
        setCode('');
        setMessage(data.message);
      } else {
        acceptLoginStep(data);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (action === 'status') setUncertain('读取失败');
      if (action === 'keepalive') setUncertain('保活未确认');
      if (action === 'logout') setUncertain('退出未确认');
      setMessage(err instanceof Error ? err.message : '账号操作失败，请稍后重试');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  useEffect(() => {
    void run('status');
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [platform]);

  // The status request completes login on the server, even after switching pages.
  const polling = expanded && !busy && method === 'qrcode' && qr && pollingStates.includes(qr.state);
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    // Both platforms issue two-minute codes. Let a pending confirmation finish.
    const deadline = Date.now() + 120_000;
    let pending = false;
    let failures = 0;
    const timer = window.setInterval(async () => {
      if (pending || request.current) return;
      if (Date.now() >= deadline) {
        window.clearInterval(timer);
        setQr(null);
        setMessage('扫码等待已超时。若已在手机上确认，请先检查账号状态，否则请重新获取二维码。');
        return;
      }
      pending = true;
      try {
        const data = await accountRequest(platform, 'qrcode/status', controller.signal);
        if (controller.signal.aborted || request.current) return;
        if (data.state.startsWith('qr_')) {
          setQr(prev => prev && { ...prev, state: data.state, message: data.message });
          setMessage(data.message);
        } else {
          acceptLoginStep(data);
        }
        failures = 0;
      } catch {
        if (controller.signal.aborted || request.current) return;
        if (++failures >= 3) {
          setQr(null);
          setMessage('连续多次未能读取扫码结果。若已在手机上确认，请先检查账号状态。');
        } else {
          setMessage('暂时无法读取扫码结果，正在重试…');
        }
      } finally {
        pending = false;
      }
    }, 2200);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [platform, polling, qr?.qrImage]);

  useEffect(() => {
    if (!resendAt || !visible) return;
    function tick() {
      const seconds = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) setResendAt(0);
    }
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [resendAt, visible]);

  function selectMethod(next: LoginMethod) {
    if (method !== next || !expanded) {
      setFrame(null);
      setQr(null);
      setMessage(next === 'qrcode' ? `请获取二维码，使用${name} App 扫码` :
        next === 'sms' ? '使用绑定的手机号接收验证码' : '请在下方官方页面完成登录');
    }
    setMethod(next);
    setExpanded(true);
  }

  function collapse() {
    setExpanded(false);
    setQr(null);
    setFrame(null);
    setMessage(session?.message || '请检查账号状态');
  }

  return {
    platform, name, session, status, saved, message, setMessage, readFailed,
    expanded, method, selectMethod, collapse, qr, frame, busy, run, acceptSession,
    qrActive: Boolean(qr && pollingStates.includes(qr.state)),
    mobile, setMobile, code, setCode, remaining,
  };
}
