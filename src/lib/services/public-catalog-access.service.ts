import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { ConfigService } from './config.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';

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
    initialCatalogRefreshToken: string;
    initialCatalogRefreshTokenExpiresAt: string;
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
    if (this.catalogAccessToken && !this.isExpired(this.catalogAccessTokenExpiresAt, 5 * 60 * 1000)) {
      return this.catalogAccessToken;
    }

    this.renewPromise ??= this.renewCatalogAccessToken().finally(() => {
      this.renewPromise = null;
    });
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
    const apiBaseUrl = this.configService.getApiBaseUrl();
    const consumerAppId = this.configService.getConsumerAppId();
    const storedRefreshToken = this.getStoredRefreshToken()?.token;
    const configuredRefreshToken = this.configService.getCatalogRefreshToken();
    const refreshToken = storedRefreshToken || configuredRefreshToken;

    if (!apiBaseUrl || !consumerAppId || !refreshToken) {
      this.pushStatus({
        consumerAppId,
        refreshExpiresSoon: false,
        state: 'missing',
        message: 'Catalog refresh token is not configured.',
      });
      throw new Error('initialCatalogRefreshToken is not configured.');
    }

    this.pushStatus({
      consumerAppId,
      refreshExpiresSoon: false,
      state: 'renewing',
      message: 'Renewing catalog access.',
    });

    const endpoints = await this.endpointsService.getEndpoints();
    const endpoint = `${apiBaseUrl}${this.interpolateConsumerAppIdPath(endpoints.renewCatalogAccess, consumerAppId)}`;

    try {
      const response = await firstValueFrom(this.http.post<CatalogAccessResponse>(endpoint, {
        initialCatalogRefreshToken: refreshToken,
      }));
      const catalogAccess = response?.catalogAccess;
      if (!catalogAccess?.catalogAccessToken || !catalogAccess?.initialCatalogRefreshToken) {
        throw new Error('Catalog access response is missing tokens.');
      }

      this.catalogAccessToken = catalogAccess.catalogAccessToken;
      this.catalogAccessTokenExpiresAt = catalogAccess.catalogAccessTokenExpiresAt;
      this.setStoredRefreshToken({
        token: catalogAccess.initialCatalogRefreshToken,
        expiresAt: catalogAccess.initialCatalogRefreshTokenExpiresAt,
      });
      this.pushStatus({
        consumerAppId,
        catalogAccessTokenExpiresAt: catalogAccess.catalogAccessTokenExpiresAt,
        refreshTokenExpiresAt: catalogAccess.initialCatalogRefreshTokenExpiresAt,
        refreshExpiresSoon: catalogAccess.refreshExpiresSoon,
        daysUntilRefreshExpiration: catalogAccess.daysUntilRefreshExpiration,
        state: 'ready',
      });
      return catalogAccess.catalogAccessToken;
    } catch (error: any) {
      if (allowConfiguredFallback && storedRefreshToken && configuredRefreshToken && storedRefreshToken !== configuredRefreshToken) {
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
      return this.memoryRefreshToken;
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
      if (!parsed?.token || this.isExpired(parsed.expiresAt)) {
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
    const consumerAppId = this.configService.getConsumerAppId();
    return consumerAppId ? `formly.publicCatalog.${consumerAppId}.refreshToken` : '';
  }

  private interpolateConsumerAppIdPath(pathTemplate: string, consumerAppId: string): string {
    const normalized = pathTemplate.startsWith('/') ? pathTemplate : `/${pathTemplate}`;
    return normalized.replace(':consumerAppId', encodeURIComponent(consumerAppId));
  }

  private isExpired(expiresAt?: string | null, skewMs = 0): boolean {
    if (!expiresAt) {
      return false;
    }
    const expiresAtMs = new Date(expiresAt).getTime();
    return Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now() + skewMs;
  }

  private pushStatus(status: PublicCatalogAccessStatus): void {
    this.statusSubject.next(status);
  }
}
