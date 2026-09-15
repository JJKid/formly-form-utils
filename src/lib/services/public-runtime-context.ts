import type { ConfigService } from './config.service';

export interface PublicRuntimeContext {
  apiBaseUrl: string;
  consumerAppId: string;
}

/** One data-only destination identity for local records and cached credentials. */
export function getPublicRuntimeContext(config: Pick<ConfigService, 'getApiBaseUrl' | 'getConsumerAppId'>): PublicRuntimeContext {
  const baseUrl = `${config.getApiBaseUrl() ?? ''}`.trim();
  return {
    apiBaseUrl: baseUrl ? new URL(baseUrl, typeof location === 'undefined' ? undefined : location.origin).href.replace(/\/+$/, '') : '',
    consumerAppId: `${config.getConsumerAppId() ?? ''}`.trim(),
  };
}

export function publicRuntimeContextKey(context: PublicRuntimeContext): string {
  return encodeURIComponent(JSON.stringify([context.apiBaseUrl, context.consumerAppId]));
}
