import { FormlyFieldConfig } from '@ngx-formly/core';
export interface FormCatalogItem {
    id: string;
    title: string;
    projectId: string;
    description?: string;
    formlyFields: FormlyFieldConfig[];
    updatedAt: string;
    sourceHash: string;
}
export interface FormCatalogSyncState {
    status: 'idle' | 'syncing' | 'ready' | 'error';
    lastSyncAt: string | null;
    source?: 'remote' | 'cache' | 'local' | 'unknown';
    message?: string;
}
export interface FormCatalogRefreshOptions {
    readerKey: string;
    includePublicForms?: boolean;
    /**
     * Persist fetched forms into local catalog cache.
     * Default: false (read-only fetch).
     * Set true for explicit offline download flows.
     */
    persistToCache?: boolean;
    projectId?: string;
    formId?: string;
    endpointPath?: string;
    source?: FormCatalogSourceOptions;
}
export type FormCatalogSourceMode = 'api' | 'local';
export interface FormCatalogSourceOptions {
    mode?: FormCatalogSourceMode;
    localAssetPath?: string;
    publicReaderToken?: string;
}
