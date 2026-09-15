import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { ConfigService } from './config.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { getPublicRuntimeContext, publicRuntimeContextKey } from './public-runtime-context';

export interface PublicCatalogAccessStatus {
  consumerAppId: string;
  catalogAccessTokenExpiresAt?: string;
  refreshTokenExpiresAt?: string;
  refreshExpiresSoon: boolean;
  daysUntilRefreshExpiration?: number;
  state: 'missing' | 'renewing' | 'ready' | 'expired' | 'invalid';
  message?: string;
}

interface CatalogAccessResponse {
  catalogAccess?: {
    consumerAppId: string;
    catalogAccessToken: string;
    catalogAccessTokenExpiresAt: string;
    catalogRefreshToken: string;
    catalogRefreshTokenExpiresAt: string;
    refreshExpiresSoon: boolean;
    daysUntilRefreshExpiration: number;
  };
}

interface StoredRefreshToken {
  token: string;
  expiresAt?: string;
}

@Injectable({
  providedIn: 'root',
})
export class PublicCatalogAccessService {
  private catalogAccessToken: string | null = null;
  private catalogAccessTokenExpiresAt: string | null = null;
  private memoryRefreshToken: StoredRefreshToken | null = null;
  private renewPromise: Promise<string> | null = null;
  private memoryContext = '';

  private readonly statusSubject = new BehaviorSubject<PublicCatalogAccessStatus>({
    consumerAppId: '',
    refreshExpiresSoon: false,
    state: 'missing',
  });

  readonly status$ = this.statusSubject.asObservable();

  constructor(
    private readonly http: HttpClient,
    private readonly configService: ConfigService,
    private readonly endpointsService: PublicRuntimeEndpointsService,
  ) {}

  async getCatalogAccessToken(): Promise<string> {
    const context = this.getStorageKey();
    if (this.memoryContext !== context) {
      this.catalogAccessToken = null;
      this.catalogAccessTokenExpiresAt = null;
      this.memoryRefreshToken = null;
      this.renewPromise = null;
      this.memoryContext = context;
    }
    if (this.catalogAccessToken && !this.isExpired(this.catalogAccessTokenExpiresAt, 5 * 60 * 1000)) {
      return this.catalogAccessToken;
    }

    if (!this.renewPromise) {
      const renewal = this.renewCatalogAccessToken().finally(() => {
        if (this.renewPromise === renewal) this.renewPromise = null;
      });
      this.renewPromise = renewal;
    }
    return this.renewPromise;
  }

  clearStoredCatalogTokens(): void {
    this.catalogAccessToken = null;
    this.catalogAccessTokenExpiresAt = null;
    this.memoryRefreshToken = null;
    const key = this.getStorageKey();
    if (!key || typeof window === 'undefined') {
      return;
    }
    window.localStorage?.removeItem(key);
    window.sessionStorage?.removeItem(key);
  }

  private async renewCatalogAccessToken(allowConfiguredFallback = true): Promise<string> {
    const { apiBaseUrl, consumerAppId } = getPublicRuntimeContext(this.configService);
    const contextKey = this.getStorageKey();
    const storedRefreshToken = this.getStoredRefreshToken()?.token;
    const configuredBootstrapToken = this.configService.getCatalogBootstrapToken();
    const refreshToken = storedRefreshToken || configuredBootstrapToken;

    if (!apiBaseUrl || !consumerAppId || !refreshToken) {
      this.pushStatus({
        consumerAppId,
        refreshExpiresSoon: false,
        state: 'missing',
        message: 'No stored catalog refresh token or configured catalogBootstrapToken is available.',
      });
      throw new Error('catalogBootstrapToken is not configured.');
    }

    this.pushStatus({
      consumerAppId,
      refreshExpiresSoon: false,
      state: 'renewing',
      message: 'Renewing catalog access.',
    });

    const endpoints = await this.endpointsService.getEndpoints();
    if (contextKey !== this.getStorageKey()) throw new Error('Public runtime context changed while renewing catalog access. Retry in the current context.');
    const endpoint = `${apiBaseUrl}${this.interpolateConsumerAppIdPath(endpoints.renewCatalogAccess, consumerAppId)}`;

    try {
      const credential = storedRefreshToken
        ? { catalogRefreshToken: storedRefreshToken }
        : { catalogBootstrapToken: configuredBootstrapToken };
      const response = await firstValueFrom(this.http.post<CatalogAccessResponse>(endpoint, credential));
      if (contextKey !== this.getStorageKey()) throw new Error('Public runtime context changed while renewing catalog access. Retry in the current context.');
      const catalogAccess = response?.catalogAccess;
      if (typeof catalogAccess?.catalogAccessToken !== 'string' || !catalogAccess.catalogAccessToken.trim()
        || typeof catalogAccess.catalogRefreshToken !== 'string' || !catalogAccess.catalogRefreshToken.trim()
        || catalogAccess.consumerAppId !== consumerAppId
        || this.isExpired(catalogAccess.catalogAccessTokenExpiresAt) || this.isExpired(catalogAccess.catalogRefreshTokenExpiresAt)) {
        throw new Error('Catalog access response has invalid tokens, expiration dates or consumer context.');
      }

      this.catalogAccessToken = catalogAccess.catalogAccessToken;
      this.catalogAccessTokenExpiresAt = catalogAccess.catalogAccessTokenExpiresAt;
      this.setStoredRefreshToken({
        token: catalogAccess.catalogRefreshToken,
        expiresAt: catalogAccess.catalogRefreshTokenExpiresAt,
      });
      this.pushStatus({
        consumerAppId,
        catalogAccessTokenExpiresAt: catalogAccess.catalogAccessTokenExpiresAt,
        refreshTokenExpiresAt: catalogAccess.catalogRefreshTokenExpiresAt,
        refreshExpiresSoon: catalogAccess.refreshExpiresSoon,
        daysUntilRefreshExpiration: catalogAccess.daysUntilRefreshExpiration,
        state: 'ready',
      });
      return catalogAccess.catalogAccessToken;
    } catch (error: any) {
      if (contextKey !== this.getStorageKey()) throw error;
      if (allowConfiguredFallback && storedRefreshToken && configuredBootstrapToken && (error?.status === 401 || error?.status === 403)) {
        this.removeStoredRefreshToken();
        return this.renewCatalogAccessToken(false);
      }

      this.catalogAccessToken = null;
      this.catalogAccessTokenExpiresAt = null;
      this.pushStatus({
        consumerAppId,
        refreshExpiresSoon: false,
        state: error?.status === 401 || error?.status === 403 ? 'invalid' : 'expired',
        message: error?.message ?? 'Could not renew catalog access.',
      });
      throw error;
    }
  }

  private getStoredRefreshToken(): StoredRefreshToken | null {
    const storageMode = this.configService.getPublicCatalogTokenStorageMode();
    if (storageMode === 'memory') {
      return this.memoryRefreshToken?.token && !this.isExpired(this.memoryRefreshToken.expiresAt) ? this.memoryRefreshToken : null;
    }

    const key = this.getStorageKey();
    if (!key || typeof window === 'undefined') {
      return null;
    }
    const storage = storageMode === 'session' ? window.sessionStorage : window.localStorage;
    const rawValue = storage?.getItem(key);
    if (!rawValue) {
      return null;
    }

    try {
      const parsed = JSON.parse(rawValue) as StoredRefreshToken;
      if (typeof parsed?.token !== 'string' || !parsed.token.trim() || this.isExpired(parsed.expiresAt)) {
        storage?.removeItem(key);
        return null;
      }
      return parsed;
    } catch {
      storage?.removeItem(key);
      return null;
    }
  }

  private setStoredRefreshToken(value: StoredRefreshToken): void {
    const storageMode = this.configService.getPublicCatalogTokenStorageMode();
    if (storageMode === 'memory') {
      this.memoryRefreshToken = value;
      return;
    }

    const key = this.getStorageKey();
    if (!key || typeof window === 'undefined') {
      return;
    }
    const storage = storageMode === 'session' ? window.sessionStorage : window.localStorage;
    storage?.setItem(key, JSON.stringify(value));
  }

  private removeStoredRefreshToken(): void {
    this.memoryRefreshToken = null;
    const key = this.getStorageKey();
    if (!key || typeof window === 'undefined') {
      return;
    }
    window.localStorage?.removeItem(key);
    window.sessionStorage?.removeItem(key);
  }

  private getStorageKey(): string {
    const context = getPublicRuntimeContext(this.configService);
    return context.consumerAppId && context.apiBaseUrl ? `formly.publicCatalog.${publicRuntimeContextKey(context)}.refreshToken` : '';
  }

  private interpolateConsumerAppIdPath(pathTemplate: string, consumerAppId: string): string {
    const normalized = pathTemplate.startsWith('/') ? pathTemplate : `/${pathTemplate}`;
    return normalized.replace(':consumerAppId', encodeURIComponent(consumerAppId));
  }

  private isExpired(expiresAt?: string | null, skewMs = 0): boolean {
    const expiresAtMs = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
    return !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() + skewMs;
  }

  private pushStatus(status: PublicCatalogAccessStatus): void {
    this.statusSubject.next(status);
  }
}
