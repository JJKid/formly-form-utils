export type FormlyRuntimeLogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug';

export interface FormlyRuntimeLogger {
  error?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
  debug?: (...args: unknown[]) => void;
}

export type PouchDBConfig = StorageConfig;
export interface StorageConfig {
  adapter?:import('formly-form-utils/core').StorageAdapter;
  localAnswersStoreName: string;
  localFormsCatalogStoreName: string;
}

export interface FormlyPublicRuntimeEndpoints {
  renewCatalogAccess: string;
  listPublishedForms: string;
  openPublishedForm: string;
  exchangeSharedLinkCode: string;
  getFormDefinition: string;
  submitFormAnswers: string;
}

export interface FormlyPublicRuntimeManifest {
  version: string;
  endpoints: FormlyPublicRuntimeEndpoints;
}

export interface FormlyBffConfig {
  apiBaseUrl: string;
  /** The backend attaches credentials. Never send the bootstrap token in this mode. */
  serverManagedCatalog?:boolean;
  catalogBootstrapToken?: string;
  consumerAppId?: string;
  publicRuntimeManifestPath?: string;
  publicRuntimeEndpoints?: Partial<FormlyPublicRuntimeEndpoints>;
  publicCatalogTokenStorage?: 'memory' | 'session' | 'local';
  publicFormAccessSessionStorage?: 'memory' | 'session';
}

export type FormlyAuthStrategy = 'none' | 'cookie' | 'bearer' | 'hybrid';

export interface FormlyAuthAdapter {
  authStrategy?: FormlyAuthStrategy;
  requestCredentialsPolicy?: RequestCredentials;
  getAccessToken?: () => string | null | Promise<string | null>;
  getCsrfToken?: () => string | null | Promise<string | null>;
  onUnauthorized?: () => void | Promise<void>;
}

export interface FormlyRuntimeConfig {
  storage?: StorageConfig;
  /** @deprecated Use storage. */
  pouchDB?: PouchDBConfig;
  bff?: FormlyBffConfig;
  auth?: FormlyAuthAdapter;
  logLevel?: FormlyRuntimeLogLevel;
  logger?: FormlyRuntimeLogger;
}
