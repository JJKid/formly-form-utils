import { Inject, Injectable, Optional } from '@angular/core';
import { FORMLY_AUTH_ADAPTER, FORMLY_RUNTIME_CONFIG } from '../tokens/formly-runtime-config.token';
import {
  FormlyAuthAdapter,
  FormlyBffConfig,
  FormlyPublicRuntimeEndpoints,
  FormlyRuntimeConfig,
  PouchDBConfig,
} from '../tokens/formly-runtime-config.interface';

@Injectable({
  providedIn: 'root'
})
export class ConfigService {
  private readonly runtimeConfig: Partial<FormlyRuntimeConfig>;
  private readonly authAdapter: FormlyAuthAdapter | null;

  constructor(
    @Optional() @Inject(FORMLY_RUNTIME_CONFIG) config: FormlyRuntimeConfig | null,
    @Optional() @Inject(FORMLY_AUTH_ADAPTER) authAdapter: FormlyAuthAdapter | null,
  ) {
    this.runtimeConfig = config ?? {};
    this.authAdapter = authAdapter ?? config?.auth ?? null;
  }

  getRuntimeConfig(): Partial<FormlyRuntimeConfig> {
    return this.runtimeConfig;
  }

  getPouchDBConfig(): PouchDBConfig | undefined {
    return this.runtimeConfig.storage ?? this.runtimeConfig.pouchDB;
  }

  getBffConfig(): FormlyBffConfig | undefined {
    return this.runtimeConfig.bff;
  }

  getAuthAdapter(): FormlyAuthAdapter | null {
    return this.authAdapter;
  }

  getApiBaseUrl(): string | null {
    const apiBaseUrl = `${this.runtimeConfig.bff?.apiBaseUrl ?? ''}`.trim();
    if (!apiBaseUrl) {
      return null;
    }
    return apiBaseUrl.replace(/\/+$/, '');
  }

  getPublicRuntimeManifestPath(): string {
    const path = `${this.runtimeConfig.bff?.publicRuntimeManifestPath ?? '/formly-form/public/runtime-manifest'}`.trim();
    return path.startsWith('/') ? path : `/${path}`;
  }

  getConfiguredPublicRuntimeEndpoints(): Partial<FormlyPublicRuntimeEndpoints> {
    return this.runtimeConfig.bff?.publicRuntimeEndpoints ?? {};
  }

  getCatalogBootstrapToken(): string {
    return `${this.runtimeConfig.bff?.catalogBootstrapToken ?? ''}`.trim();
  }

  getConsumerAppId(): string {
    return `${this.runtimeConfig.bff?.consumerAppId ?? ''}`.trim();
  }

  getPublicFormAccessSessionStorageMode(): 'memory' | 'session' {
    const storageMode = this.runtimeConfig.bff?.publicFormAccessSessionStorage;
    return storageMode === 'memory' ? 'memory' : 'session';
  }

  getPublicCatalogTokenStorageMode(): 'memory' | 'session' | 'local' {
    const storageMode = this.runtimeConfig.bff?.publicCatalogTokenStorage;
    if (storageMode === 'memory' || storageMode === 'session') {
      return storageMode;
    }
    return 'local';
  }

  normalizeBffPath(value: string | undefined, key: keyof FormlyBffConfig | keyof FormlyPublicRuntimeEndpoints): string {
    const path = `${value ?? ''}`.trim();
    if (!path) {
      throw new Error(`Formly BFF config is missing ${key}.`);
    }
    return path;
  }
}
