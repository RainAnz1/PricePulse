import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';

export function validateOrigin(req: Request) {
  const origin = req.get('origin');
  const fetchSite = req.get('sec-fetch-site');
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
    throw new ForbiddenException('请从当前 PricePulse 页面发起请求');
  }
  if (!origin) return;
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol) ||
        (fetchSite !== 'same-origin' && parsed.host !== req.get('host'))) {
      throw new ForbiddenException('非法的请求来源协议');
    }
  } catch {
    throw new ForbiddenException('非法的请求来源');
  }
}
