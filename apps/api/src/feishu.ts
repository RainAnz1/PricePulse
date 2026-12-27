import { BadRequestException, Body, ConflictException, Controller, Get, Header, Post, Req, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Request } from 'express';
import { getDataRoot, writeLocalJson } from './local-data';
import { validateOrigin } from './request-origin';

type PushStatus = 'success' | 'error' | 'unknown';
type PushKind = 'drop' | 'target' | 'delist' | 'session' | 'test';

export interface FeishuResult {
  ok: boolean;
  message: string;
  // Missing when no delivery was attempted (disabled or not configured).
  status?: PushStatus;
  configVersion?: string;
}

export interface FeishuWebhookConfig {
  webhookUrl: string;
  secret: string;
  enabled: boolean;
  notifyOnPriceDrop: boolean;
  notifyOnDelist: boolean;
  notifyOnSessionExpire: boolean;
  updatedAt: string;
  version?: string;
  lastPushAt?: string;
  lastPushStatus?: PushStatus;
  lastPushKind?: PushKind;
  lastPushMessage?: string;
}

export interface PriceDropAlertPayload {
  platform: 'jd' | 'taobao';
  productId: string;
  title: string;
  shopName: string;
  url: string;
  previousPrice: number | null;
  targetPrice?: number;
  spec?: string;
  currentFinalPrice: number;
  pagePrice: number;
  couponPrice: number | null;
  subsidyPrice: number | null;
  coupons: string[];
  hasSubsidy: boolean;
  subsidyLabel: string | null;
  allTimeLow: number;
  isNewAllTimeLow: boolean;
}

function getFeishuConfigPath(): string {
  return join(getDataRoot(), 'PriceDrop', 'data', 'feishu.json');
}

const notificationFlags = ['enabled', 'notifyOnPriceDrop', 'notifyOnDelist', 'notifyOnSessionExpire'] as const;

function validFeishuFields(value: Partial<FeishuWebhookConfig>) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    (value.webhookUrl === undefined || typeof value.webhookUrl === 'string') &&
    (value.secret === undefined || typeof value.secret === 'string') &&
    notificationFlags.every(key => value[key] === undefined || typeof value[key] === 'boolean');
}

export function loadFeishuConfig(strict = false): FeishuWebhookConfig {
  let parsed: Partial<FeishuWebhookConfig> = {};
  try {
    const data = JSON.parse(readFileSync(getFeishuConfigPath(), 'utf-8').replace(/^\uFEFF/, ''));
    if (!validFeishuFields(data) || (data.version !== undefined && typeof data.version !== 'string') ||
        (data.updatedAt !== undefined && typeof data.updatedAt !== 'string')) {
      throw new Error('Invalid Feishu configuration');
    }
    parsed = data;
  } catch (error) {
    // 配置不可读时暂停后台通知，不能阻塞商品入库或允许设置页覆盖原文件。
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ServiceUnavailableException('无法读取飞书设置，请检查 feishu.json 内容和文件权限');
    }
  }
  return {
    ...parsed,
    webhookUrl: parsed.webhookUrl?.trim() ?? '',
    secret: parsed.secret?.trim() ?? '',
    enabled: parsed.enabled ?? Boolean(parsed.webhookUrl),
    notifyOnPriceDrop: parsed.notifyOnPriceDrop ?? true,
    notifyOnDelist: parsed.notifyOnDelist ?? true,
    notifyOnSessionExpire: parsed.notifyOnSessionExpire ?? true,
    updatedAt: parsed.updatedAt ?? '',
  };
}

function publicFeishuConfig(config: FeishuWebhookConfig) {
  return {
    version: config.version ?? config.updatedAt,
    hasWebhook: Boolean(config.webhookUrl),
    hasSecret: Boolean(config.secret),
    enabled: config.enabled,
    notifyOnPriceDrop: config.notifyOnPriceDrop,
    notifyOnDelist: config.notifyOnDelist,
    notifyOnSessionExpire: config.notifyOnSessionExpire,
    lastPushAt: config.lastPushAt,
    lastPushStatus: config.lastPushStatus,
    lastPushKind: config.lastPushKind,
  };
}

function checkConfigVersion(req: Request, config: FeishuWebhookConfig, expected?: string) {
  // A tab opened before the upgrade can still submit the old robot's credentials.
  if (expected === undefined && (req.get('origin') || req.get('sec-fetch-site'))) {
    throw new ConflictException('当前页面缺少飞书设置版本，请刷新页面后再操作');
  }
  if (expected !== undefined && expected !== (config.version ?? config.updatedAt)) {
    throw new ConflictException('飞书设置已在其他页面修改，请重新读取后再操作');
  }
}

export function saveFeishuConfig(config: FeishuWebhookConfig): FeishuWebhookConfig {
  writeLocalJson(getFeishuConfigPath(), config);
  return config;
}

function buildFeishuSign(secret: string): { timestamp: string; sign: string } {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const stringToSign = `${timestamp}\n${secret}`;
  const sign = createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp, sign };
}

export async function sendFeishuCard(
  card: Record<string, unknown>, force = false, kind?: PushKind, config = loadFeishuConfig(),
): Promise<FeishuResult> {
  if (!config.webhookUrl) {
    return { ok: false, message: '尚未配置飞书 Webhook 地址' };
  }
  if (!config.enabled && !force) {
    return { ok: false, message: '飞书推送当前处于关闭状态' };
  }

  const body: Record<string, unknown> = {
    msg_type: 'interactive',
    card,
  };

  if (config.secret.trim()) {
    const { timestamp, sign } = buildFeishuSign(config.secret.trim());
    body.timestamp = timestamp;
    body.sign = sign;
  }

  let status: PushStatus = 'unknown';
  let message: string;
  try {
    const res = await fetch(config.webhookUrl, {
      signal: AbortSignal.timeout(6000),
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { code?: number; StatusCode?: number };
    const code = json.code ?? json.StatusCode;
    if (res.ok && code === 0) {
      status = 'success';
      message = '飞书卡片推送成功';
    } else if (typeof code === 'number' && code !== 0) {
      status = 'error';
      message = `飞书拒绝了推送（错误码 ${code}），请检查机器人地址和签名设置`;
    } else {
      message = `飞书未确认推送结果（HTTP ${res.status}），请先查看群消息`;
    }
  } catch {
    message = '未收到飞书的有效响应，请检查网络和群消息后再试';
  }

  try {
    const latest = loadFeishuConfig(true);
    if (latest.webhookUrl === config.webhookUrl && latest.secret === config.secret) {
      saveFeishuConfig({
        ...latest,
        lastPushAt: new Date().toISOString(),
        lastPushStatus: status,
        lastPushKind: kind,
        lastPushMessage: message,
      });
    }
  } catch {
    message += '，本次推送状态未能保存';
  }
  return { ok: status === 'success', message, status, configVersion: config.version ?? config.updatedAt };
}

export async function notifyPriceDropToFeishu(
  payload: PriceDropAlertPayload, force = false, retryVersion?: string,
): Promise<FeishuResult> {
  const config = loadFeishuConfig();
  if (retryVersion !== undefined && retryVersion !== (config.version ?? config.updatedAt)) {
    return { ok: false, message: '飞书设置已变更，已取消补发' };
  }
  if (!force && (!config.enabled || !config.notifyOnPriceDrop || !config.webhookUrl)) {
    return { ok: false, message: '未开启降价推送或未配置 Webhook' };
  }

  const { previousPrice, currentFinalPrice, targetPrice } = payload;
  const drop = previousPrice !== null && previousPrice > currentFinalPrice
    ? previousPrice - currentFinalPrice : 0;
  const change = drop > 0 && previousPrice
    ? `（直降 **¥${drop.toFixed(2)}** / **-${(drop / previousPrice * 100).toFixed(1)}%**）` : '';
  const platformName = payload.platform === 'jd' ? '京东' : '淘宝 / 天猫';
  const couponSummary = payload.coupons.length > 0 ? payload.coupons.join('、') : '未采到其他优惠明细';
  const subsidySummary = payload.hasSubsidy
    ? `支持国补 (${payload.subsidyLabel || '政府补贴'}) · 国补后 ¥${payload.subsidyPrice?.toFixed(2) ?? payload.currentFinalPrice.toFixed(2)}`
    : '暂未检测到国补标识';
  const lowCompare = payload.isNewAllTimeLow
    ? `🔥 已创监控以来新史低（¥${payload.allTimeLow.toFixed(2)}）`
    : previousPrice === null ? '首次采到到手价'
    : currentFinalPrice === payload.allTimeLow ? `与监控以来最低价持平（¥${payload.allTimeLow.toFixed(2)}）`
    : `历史最低价：¥${payload.allTimeLow.toFixed(2)}（距史低还差 ¥${(currentFinalPrice - payload.allTimeLow).toFixed(2)}）`;

  const card = {
    config: { wide_screen_mode: true },
    header: {
      template: payload.isNewAllTimeLow ? 'red' : 'green',
      title: {
        tag: 'plain_text',
        content: `【${platformName} · ${targetPrice != null ? '已到目标价' : '降价提醒'}】¥${currentFinalPrice.toFixed(2)} ${payload.title.slice(0, 40)}`,
      },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: [
            `**商品名称**：${payload.title}`,
            `**所属店铺**：${payload.shopName || platformName}`,
            ...(payload.spec ? [`**规格**：${payload.spec}`] : []),
            ...(targetPrice != null ? [`**目标价**：¥${targetPrice.toFixed(2)}`] : []),
            ...(previousPrice != null ? [`**上次到手价**：¥${previousPrice.toFixed(2)}`] : []),
            `**当前预估到手价**：**¥${currentFinalPrice.toFixed(2)}** ${change}`,
            `**价格拆解**：页面标价 ¥${payload.pagePrice.toFixed(2)}${
              payload.couponPrice !== null ? ` ｜ 券后价 ¥${payload.couponPrice.toFixed(2)}` : ''
            }${payload.subsidyPrice !== null ? ` ｜ 国补价 ¥${payload.subsidyPrice.toFixed(2)}` : ''}`,
            `**页面优惠**：${couponSummary}`,
            `**国家补贴（国补）**：${subsidySummary}`,
            `**史低价对比**：${lowCompare}`,
          ].join('\n'),
        },
      },
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: `前往${platformName}查看商品` },
            type: 'primary',
            url: payload.url,
          },
        ],
      },
    ],
  };

  return sendFeishuCard(card, force, targetPrice == null ? 'drop' : 'target', config);
}

export async function notifyDelistToFeishu(params: {
  platform: 'jd' | 'taobao';
  title: string;
  url: string;
  lastPrice: number;
  referenceOnly?: boolean;
  spec?: string;
  reason: string;
}): Promise<FeishuResult> {
  const config = loadFeishuConfig();
  if (!config.enabled || !config.notifyOnDelist || !config.webhookUrl) {
    return { ok: false, message: '未开启下架提醒' };
  }
  const platformName = params.platform === 'jd' ? '京东' : '淘宝 / 天猫';
  const card = {
    config: { wide_screen_mode: true },
    header: {
      template: 'orange',
      title: { tag: 'plain_text', content: `⚠️ 【商品下架/无货提醒】${params.title.slice(0, 36)}` },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: [
            `**监控平台**：${platformName}`,
            `**商品名称**：${params.title}`,
            ...(params.spec ? [`**规格**：${params.spec}`] : []),
            `**当前状态**：${params.reason}`,
            `**${params.referenceOnly ? '上次页面参考价' : '上次到手价'}**：¥${params.lastPrice.toFixed(2)}`,
          ].join('\n'),
        },
      },
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '查看原商品页面' },
            type: 'default',
            url: params.url,
          },
        ],
      },
    ],
  };
  return sendFeishuCard(card, false, 'delist', config);
}

export async function notifySessionExpiredToFeishu(platform: 'jd' | 'taobao', detail?: string) {
  const config = loadFeishuConfig();
  if (!config.enabled || !config.notifyOnSessionExpire || !config.webhookUrl) {
    return { ok: false, message: '未开启登录态失效提醒' };
  }
  const platformName = platform === 'jd' ? '京东' : '淘宝 / 天猫';
  const card = {
    config: { wide_screen_mode: true },
    header: {
      template: 'wathet',
      title: { tag: 'plain_text', content: `🔐 【登录态失效告警】${platformName}会话需重新扫码` },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: [
            `**告警平台**：${platformName}`,
            `**告警原因**：${detail || '检测到登录 Cookie 已过期或触发登录拦截，可能影响券后价与国补价格抓取'}`,
            `**处理建议**：请打开 PricePulse 的平台账号页面，重新登录并完成平台验证。`,
          ].join('\n'),
        },
      },
    ],
  };
  return sendFeishuCard(card, false, 'session', config);
}

@Controller('feishu')
export class FeishuController {
  @Get('config')
  @Header('Cache-Control', 'no-store')
  getConfig() {
    return publicFeishuConfig(loadFeishuConfig(true));
  }

  @Post('config')
  updateConfig(
    @Body()
    body: {
      expectedVersion?: string;
      webhookUrl?: string;
      secret?: string;
      clearWebhook?: boolean;
      clearSecret?: boolean;
      enabled?: boolean;
      notifyOnPriceDrop?: boolean;
      notifyOnDelist?: boolean;
      notifyOnSessionExpire?: boolean;
    },
    @Req() req: Request,
  ) {
    validateOrigin(req);
    if (!validFeishuFields(body) || (body.clearWebhook !== undefined && typeof body.clearWebhook !== 'boolean') ||
        (body.clearSecret !== undefined && typeof body.clearSecret !== 'boolean')) {
      throw new BadRequestException('飞书设置格式不正确');
    }
    const current = loadFeishuConfig(true);
    checkConfigVersion(req, current, body.expectedVersion);
    const newUrl = body.webhookUrl?.trim();
    const newSecret = body.secret?.trim();
    if ((body.clearWebhook && (newUrl || newSecret)) || (body.clearSecret && newSecret)) {
      throw new BadRequestException('请分别执行清除或替换操作');
    }
    // Legacy scripts used blank fields to delete credentials. Never silently keep sending.
    if (body.expectedVersion === undefined && !body.clearWebhook) {
      if (newUrl === '' && current.webhookUrl && body.clearWebhook === undefined) {
        throw new BadRequestException('保留已有地址请省略 webhookUrl，移除机器人和密钥请传 clearWebhook: true');
      }
      if (newSecret === '' && current.secret && body.clearSecret === undefined) {
        throw new BadRequestException('保留已有密钥请省略 secret，仅清除签名密钥请传 clearSecret: true');
      }
    }
    if (newUrl && !/^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/.test(newUrl)) {
      throw new BadRequestException('请输入有效的飞书自定义机器人 Webhook 地址（https://open.feishu.cn/open-apis/bot/v2/hook/...）');
    }
    const webhookUrl = body.clearWebhook ? '' : newUrl || current.webhookUrl;
    const secret = body.clearWebhook || body.clearSecret ? '' : newSecret || current.secret;
    if (!webhookUrl && !body.clearWebhook && (body.enabled || newSecret)) {
      throw new BadRequestException('请先填写飞书机器人 Webhook 地址');
    }
    const sameRobot = webhookUrl === current.webhookUrl && secret === current.secret;
    const saved = saveFeishuConfig({
      ...current,
      webhookUrl,
      secret,
      enabled: Boolean(webhookUrl) && (body.enabled ?? (current.webhookUrl ? current.enabled : true)),
      notifyOnPriceDrop: body.notifyOnPriceDrop ?? current.notifyOnPriceDrop,
      notifyOnDelist: body.notifyOnDelist ?? current.notifyOnDelist,
      notifyOnSessionExpire: body.notifyOnSessionExpire ?? current.notifyOnSessionExpire,
      updatedAt: new Date().toISOString(),
      version: randomUUID(),
      lastPushAt: sameRobot ? current.lastPushAt : undefined,
      lastPushStatus: sameRobot ? current.lastPushStatus : undefined,
      lastPushKind: sameRobot ? current.lastPushKind : undefined,
      lastPushMessage: sameRobot ? current.lastPushMessage : undefined,
    });
    return {
      ...publicFeishuConfig(saved),
      message: body.clearWebhook ? '已移除机器人和签名密钥，自动推送已关闭' : '飞书设置已保存',
    };
  }

  @Post('test')
  async sendTest(@Req() req: Request, @Body() body?: { expectedVersion?: string }) {
    validateOrigin(req);
    const cfg = loadFeishuConfig(true);
    checkConfigVersion(req, cfg, body?.expectedVersion);
    if (!cfg.webhookUrl) {
      throw new BadRequestException('请先填写并保存飞书机器人 Webhook 地址');
    }
    const card = {
      config: { wide_screen_mode: true },
      header: {
        template: 'green',
        title: { tag: 'plain_text', content: 'PricePulse 飞书推送测试' },
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: [
              `**自动推送**：${cfg.enabled ? '已启用' : '已关闭，本次为手动测试'}`,
              `**已选通知项**：${[
                cfg.notifyOnPriceDrop ? '有货降价或达到目标价' : '',
                cfg.notifyOnDelist ? '商品下架/无货提醒' : '',
                cfg.notifyOnSessionExpire ? '京东登录失效提醒' : '',
              ]
                .filter(Boolean)
                .join('、') || '无'}`,
              `**测试时间**：${new Date().toLocaleString('zh-CN')}`,
            ].join('\n'),
          },
        },
      ],
    };
    const result = await sendFeishuCard(card, true, 'test', cfg);
    if (!result.ok) {
      throw new BadRequestException(result.message);
    }
    return { ok: result.ok, message: result.message };
  }
}
