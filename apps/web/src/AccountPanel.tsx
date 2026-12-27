import type { usePlatformAccount } from './accounts';
import { RemoteBrowserViewport } from './RemoteBrowserViewport';

type Account = ReturnType<typeof usePlatformAccount>;

function lastActivity(session: Account['session']) {
  const value = session?.lastKeepAliveAt || session?.updatedAt;
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function SmsLogin({ account }: { account: Account }) {
  const { platform, name, busy, mobile, setMobile, code, setCode, run, remaining } = account;
  const phoneId = `${platform}-phone`;
  const codeId = `${platform}-code`;
  return (
    <form className="apple-sms-form" onSubmit={event => {
      event.preventDefault();
      if (!busy) void run('sms/login');
    }}>
      <div className="sms-grid-row">
        <div className="apple-field">
          <label htmlFor={phoneId}>{name}绑定手机号</label>
          <div className="field-inline">
            <input id={phoneId} type="tel" inputMode="numeric" autoComplete="tel-national" required
              value={mobile} disabled={Boolean(busy)} maxLength={11} placeholder="11 位手机号"
              onChange={event => { setMobile(event.target.value); setCode(''); }} />
            <button type="button" className="apple-btn-secondary" disabled={Boolean(busy) || remaining > 0}
              onClick={() => void run('sms/send')}>
              {busy === 'sms/send' ? '发送中…' : remaining > 0 ? `${remaining}s 后重发` : '获取验证码'}
            </button>
          </div>
        </div>
        <div className="apple-field">
          <label htmlFor={codeId}>短信验证码</label>
          <div className="field-inline">
            <input id={codeId} type="text" inputMode="numeric" autoComplete="one-time-code" required
              value={code} disabled={Boolean(busy)} maxLength={6} placeholder={platform === 'jd' ? '6 位验证码' : '4 至 6 位验证码'}
              onChange={event => setCode(event.target.value)} />
            <button type="submit" className="apple-btn-primary" disabled={Boolean(busy)}>
              {busy === 'sms/login' ? '登录中…' : '登录并保存'}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

function QrLogin({ account }: { account: Account }) {
  const { qr, name, qrActive, run, busy, selectMethod } = account;
  return (
    <div className={qrActive ? 'qr-card-row' : 'button-group'}>
      {qrActive && qr?.qrImage && (
        <div className="qr-image-frame">
          <img src={qr.qrImage} alt={`${name}扫码登录`} width={138} height={138} />
        </div>
      )}
      <div className="qr-copy">
        {qrActive && <strong>{qr?.state === 'qr_scanned' ? '请在手机上确认登录' : `使用${name} App 扫码登录`}</strong>}
        <div className="button-group">
          <button type="button" className="apple-btn-primary sm" disabled={Boolean(busy)}
            onClick={() => void run('qrcode/start')}>
            {busy === 'qrcode/start' ? '正在获取…' : qr ? '刷新二维码' : `获取${name}登录二维码`}
          </button>
          {qr && <button type="button" className="apple-btn-secondary sm" disabled={Boolean(busy)}
            onClick={() => selectMethod('remote')}>打开实时画面</button>}
        </div>
      </div>
    </div>
  );
}

export function AccountPanel({ account }: { account: Account }) {
  const { platform, session, name, saved, readFailed, status, message, expanded, method, busy, run } = account;
  const jd = platform === 'jd';
  const active = session?.state === 'logged_in' && !readFailed;
  const loginActive = account.qrActive || (expanded && (method === 'mobile' || method === 'remote'));
  const methods: [Account['method'], string][] = [
    ['qrcode', '扫码登录'], ['sms', '短信登录'], ['remote', '实时画面'],
  ];
  if (jd) methods.push(['mobile', '京东手机版']);

  return (
    <section className="apple-surface settings-surface">
      <div className="surface-header">
        <div>
          <h2>{jd ? '京东' : '淘宝 / 天猫'}</h2>
          <p>{jd ? '检查状态会向京东确认登录。部分商品还需要手机版登录。' :
            '检查本地凭据只读取已保存的记录。商品页仍可能要求重新登录或验证。'}</p>
        </div>
        <span className={`apple-badge ${active ? 'green' : 'neutral'}`}>{status}</span>
      </div>
      <div className="settings-body">
        <div className="apple-callout" role="status">{message}</div>
        {saved && session && <div className="account-cells">
          <div className="account-cell">
            <span>{readFailed ? '上次读取的账号' : '账号昵称'}</span>
            <strong>{session.nickname || '—'}</strong>
          </div>
          <div className="account-cell">
            <span>账号标识 ({jd ? 'PIN' : 'UID'})</span>
            <strong className="sf-mono">{session.pin || '—'}</strong>
          </div>
          <div className="account-cell">
            <span>{jd ? '手机版凭据' : '本地 Cookie'}</span>
            <strong>{jd ? (session.mobileLoginReady ? '已保存' : session.mobileLoginReady === false ? '未保存' : '待检查')
              : `${session.cookieCount ?? 0} 项`}</strong>
          </div>
          <div className="account-cell">
            <span>最近登录或保活</span>
            <strong>{lastActivity(session)}</strong>
          </div>
        </div>}
        <div className="button-group">
          <button type="button" className="apple-btn-secondary sm" disabled={Boolean(busy) || loginActive}
            onClick={() => void run('status')}>
            {busy === 'status' ? '正在检查…' : jd ? '检查京东状态' : '检查本地凭据'}
          </button>
          {!jd && saved && <button type="button" className="apple-btn-secondary sm" disabled={Boolean(busy) || loginActive}
            onClick={() => void run('keepalive')}>{busy === 'keepalive' ? '正在保活…' : '立即保活'}</button>}
          {jd && !expanded && <button type="button" className="apple-btn-secondary sm" disabled={Boolean(busy)}
            onClick={() => account.selectMethod('mobile')}>{session?.mobileLoginReady ? '重新登录京东手机版' : '登录京东手机版'}</button>}
          <button type="button" disabled={Boolean(busy)} aria-expanded={expanded}
            className={saved || expanded ? 'apple-btn-secondary sm' : 'apple-btn-primary sm'}
            onClick={() => expanded ? account.collapse() : account.selectMethod('qrcode')}>
            {expanded ? '收起登录面板' : saved ? '切换账号' : `登录${name}`}
          </button>
          {(saved || session?.canClearSession) && <button type="button" className="apple-btn-danger sm" disabled={Boolean(busy) || loginActive}
            onClick={() => void run('logout')}>{busy === 'logout' ? '退出中…' : '退出账号'}</button>}
        </div>
        {expanded && (
          <div className="apple-auth-group">
            <div className="apple-segmented" role="group" aria-label={`${name}登录方式`}>
              {methods.map(([key, label]) => (
                <button type="button" key={key} className={key === method ? 'active' : ''} aria-pressed={key === method}
                  disabled={Boolean(busy)} onClick={() => account.selectMethod(key)}>{label}</button>
              ))}
            </div>
            {method === 'qrcode' ? <QrLogin account={account} /> :
              method === 'sms' ? <SmsLogin account={account} /> : (
                <RemoteBrowserViewport key={method} platform={platform} jdMobile={method === 'mobile'}
                  initialFrame={account.frame} onMessage={account.setMessage} onLoggedIn={account.acceptSession} />
              )}
          </div>
        )}
      </div>
    </section>
  );
}
