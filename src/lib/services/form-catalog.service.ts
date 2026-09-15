import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import type PouchDB from 'pouchdb';
import {
  FormCatalogItem,
  FormCatalogRefreshOptions,
  FormCatalogSourceMode,
  FormCatalogSyncState,
} from '../interfaces/form-catalog.interface';
import { ConfigService } from './config.service';
import { PublicCatalogAccessService } from './public-catalog-access.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { PublicFormAccessService } from './public-form-access.service';
import { PublicFormAccessSession, PublicFormDefinition, PublicFormDefinitionAccess } from '../interfaces/public-form-access.interface';
import { getPublicRuntimeContext, publicRuntimeContextKey } from './public-runtime-context';

interface CatalogDoc {
  _id: string;
  _rev?: string;
  type: 'questionnaire';
  formId: string;
  title: string;
  projectId: string;
  description?: string;
  formlyFields: FormlyFieldConfig[];
  updatedAt: string;
  sourceHash: string;
  publicUrl?: string;
  sharedLinkEnabled?: boolean;
  visibleInCatalog?: boolean;
}

interface FormDefinitionDoc {
  _id: string;
  _rev?: string;
  type: 'public-form-definition';
  definition: PublicFormDefinition;
}

type CatalogDocument = CatalogDoc | FormDefinitionDoc;

interface FormObjectId {
  $oid?: string;
}

interface FormRecord {
  _id?: string | number | FormObjectId;
  id?: string | number | FormObjectId;
  filename?: string;
  projectId?: string;
  project_id?: string;
  publicUrl?: string;
  sharedLinkEnabled?: boolean;
  visibleInCatalog?: boolean;
  fields?: FormlyFieldConfig[];
  title?: string;
  description?: string;
  updatedAt?: string;
  __v?: number;
}

interface FormsResponse {
  forms?: FormRecord[];
  userForms?: FormRecord[];
  documents?: FormRecord[];
  data?: FormRecord[];
  items?: FormRecord[];
  results?: FormRecord[];
  existingForm?: FormRecord;
  document?: FormRecord;
}

@Injectable({
  providedIn: 'root',
})
export class FormCatalogService {
  private localPouchDB: PouchDB.Database<CatalogDocument> | null = null;
  private localCatalogDbName: string | null = null;
  private formsBaseUrl: string | null = null;
  private initPromise: Promise<void> | null = null;
  private readonly runtimeContextKey: string;
  private readonly syncStateSubject = new BehaviorSubject<FormCatalogSyncState>({
    status: 'idle',
    lastSyncAt: null,
    source: 'unknown',
  });

  readonly syncState$ = this.syncStateSubject.asObservable();

  constructor(
    private readonly http: HttpClient,
    private readonly configService: ConfigService,
    private readonly publicCatalogAccessService: PublicCatalogAccessService,
    private readonly endpointsService: PublicRuntimeEndpointsService,
    private readonly logger: FormlyRuntimeLoggerService,
    private readonly publicFormAccess: PublicFormAccessService,
  ) {
    this.runtimeContextKey = publicRuntimeContextKey(getPublicRuntimeContext(this.configService));
    const pouchDBConfig = this.configService.getPouchDBConfig();
    if (pouchDBConfig?.localFormsCatalogStoreName) {
      this.localCatalogDbName = `${pouchDBConfig.localFormsCatalogStoreName}:${this.runtimeContextKey}`;
    } else {
      this.logger.error('PouchDB local configuration not found for form catalog.', undefined, 'FormCatalog');
    }

    this.formsBaseUrl = this.configService.getApiBaseUrl();
    if (!this.formsBaseUrl) {
      this.logger.error('BFF/forms base URL is not configured for form catalog fetch.', undefined, 'FormCatalog');
    }
  }

  getSyncStateSnapshot(): FormCatalogSyncState {
    return this.syncStateSubject.value;
  }

  async getById(id: string): Promise<FormCatalogItem | null> {
    if (!(await this.localCatalogDbExists())) {
      return null;
    }

    try {
      const doc = await this.withPouchRetry((localPouchDB) => localPouchDB.get(this.buildDocId(id)));
      if (doc.type !== 'questionnaire') throw new Error('The stored record is not a catalog entry.');
      return this.toCatalogItem(doc);
    } catch (error: any) {
      if (error?.status === 404) {
        return null;
      }
      this.logger.error('Form catalog getById failed.', { error }, 'FormCatalog');
      this.pushSyncState({ status: 'error', lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'cache', message: 'The stored catalog entry could not be read.' });
      throw error;
    }
  }

  async listByProject(projectId?: string): Promise<FormCatalogItem[]> {
    if (!(await this.localCatalogDbExists())) {
      return [];
    }

    try {
      const result = await this.withPouchRetry(
        (localPouchDB) => localPouchDB.allDocs({ include_docs: true }),
      );
      const docs = result.rows
        .map((row) => row.doc)
        .filter((doc): doc is PouchDB.Core.ExistingDocument<CatalogDoc> => !!doc && doc.type === 'questionnaire');

      const filtered = projectId
        ? docs.filter((doc) => this.normalizeComparable(doc.projectId) === this.normalizeComparable(projectId))
        : docs;

      return filtered
        .map((doc) => this.toCatalogItem(doc))
        .sort((a, b) => a.title.localeCompare(b.title));
    } catch (error) {
      this.logger.error('Form catalog listByProject failed.', { error }, 'FormCatalog');
      this.pushSyncState({ status: 'error', lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'cache', message: 'The stored catalog could not be read.' });
      throw error;
    }
  }

  async fetchCatalog(options: FormCatalogRefreshOptions): Promise<FormCatalogItem[]> {
    const sourceMode = this.resolveSourceMode(options);
    return sourceMode === 'local'
      ? this.fetchCatalogFromLocal(options)
      : this.fetchCatalogFromApi(options);
  }

  async fetchCatalogFromApi(options: FormCatalogRefreshOptions): Promise<FormCatalogItem[]> {
    this.assertRuntimeContext();
    if (!this.formsBaseUrl) {
      throw new Error('BFF/forms base URL is not configured.');
    }

    if (!this.isBrowserOnline()) {
      const cachedItems = await this.listFromCache(options);
      if (cachedItems.length > 0) {
        this.pushSyncState({
          status: 'ready',
          lastSyncAt: this.syncStateSubject.value.lastSyncAt,
          source: 'cache',
          message: `Using cached catalog (${cachedItems.length} forms) while offline.`,
        });
        return cachedItems;
      }

      this.pushSyncState({
        status: 'error',
        lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'cache',
        message: 'Offline and no cached forms available.',
      });
      throw new Error('Offline and no cached forms available.');
    }

    const publicFormAccessToken = `${options.publicFormAccessToken ?? ''}`.trim();
    if (publicFormAccessToken && !options.formId) {
      throw new Error('formId is required when publicFormAccessToken is provided.');
    }

    const publicEndpoints = options.endpointPath ? null : await this.endpointsService.getEndpoints();
    this.assertRuntimeContext();
    const endpointPath = `${options.endpointPath ?? (publicFormAccessToken ? publicEndpoints!.getFormDefinition : publicEndpoints!.listPublishedForms)}`.trim();
    const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    const endpoint = publicFormAccessToken && options.formId
      ? `${this.formsBaseUrl}${this.interpolateFormIdPath(normalizedPath, options.formId)}`
      : `${this.formsBaseUrl}${normalizedPath}`;
    let params = new HttpParams();

    if (options.projectId) {
      params = params.set('projectId', options.projectId);
    }

    let catalogAccessToken = '';
    if (!publicFormAccessToken) {
      try {
        catalogAccessToken = await this.publicCatalogAccessService.getCatalogAccessToken();
      } catch (error) {
        this.pushSyncState({
          status: 'error',
          lastSyncAt: this.syncStateSubject.value.lastSyncAt,
          source: 'remote',
          message: 'catalogBootstrapToken is not configured or is invalid.',
        });
        throw error;
      }
    }

    if (!publicFormAccessToken && !catalogAccessToken) {
      this.pushSyncState({
        status: 'error',
        lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'remote',
        message: 'catalogBootstrapToken is not configured.',
      });
      throw new Error('catalogBootstrapToken is not configured.');
    }

    // Configuration can change while the manifest or permission is loading.
    // Never send the new destination's credential to this instance's old URL.
    this.assertRuntimeContext();
    const headers = publicFormAccessToken
      ? { Authorization: `Bearer ${publicFormAccessToken}` }
      : { Authorization: `Bearer ${catalogAccessToken}` };

    this.pushSyncState({
      status: 'syncing',
      lastSyncAt: this.syncStateSubject.value.lastSyncAt,
      source: 'remote',
      message: publicFormAccessToken ? 'Fetching form with public access session.' : 'Fetching public catalog.',
    });

    try {
      const response = await firstValueFrom(this.http.get<FormsResponse>(endpoint, { params, headers }));
      this.assertRuntimeContext();
      const items = this.extractRecords(response)
        .map((record) => this.mapFormRecord(record))
        .filter((item): item is FormCatalogItem => !!item)
        .filter((item) => this.matchesProjectFilter(item.projectId, options.projectId))
        .filter((item) => this.matchesFormIdFilter(item.id, options.formId));

      if (this.shouldPersistToCache(options)) {
        try {
          await this.upsertMany(items, options);
        } catch (cacheError) {
          this.logger.warn('Form catalog cache upsert failed. Continuing without blocking fetch.', { cacheError }, 'FormCatalog');
        }
      }

      this.assertRuntimeContext();
      const nowIso = new Date().toISOString();
      this.pushSyncState({
        status: 'ready',
        lastSyncAt: nowIso,
        source: 'remote',
        message: `Catalog refreshed (${items.length} forms).`,
      });
      return items;
    } catch (error: any) {
      // A rejected permission is not a network outage. Never disguise it with
      // previously downloaded catalog entries.
      this.assertRuntimeContext();
      if (error?.status === 401 || error?.status === 403) {
        this.pushSyncState({ status: 'error', lastSyncAt: this.syncStateSubject.value.lastSyncAt,
          source: 'remote', message: 'The server rejected permission to read this catalog.' });
        throw error;
      }
      const cachedItems = await this.listFromCache(options);
      if (cachedItems.length > 0) {
        this.pushSyncState({
          status: 'ready',
          lastSyncAt: this.syncStateSubject.value.lastSyncAt,
          source: 'cache',
          message: `Using cached catalog (${cachedItems.length} forms).`,
        });
        return cachedItems;
      }

      this.pushSyncState({
        status: 'error',
        lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'remote',
        message: error?.message ?? 'Failed to fetch forms catalog.',
      });
      throw error;
    }
  }

  async downloadCatalogForOffline(options: FormCatalogRefreshOptions): Promise<number> {
    this.assertRuntimeContext();
    if (this.resolveSourceMode(options) !== 'local' && !this.isBrowserOnline()) {
      throw new Error('Connect to the network before downloading forms and their reading permissions.');
    }
    const items = await this.fetchCatalog({
      ...options,
      persistToCache: true,
    });
    if (this.resolveSourceMode(options) !== 'local') {
      this.pushSyncState({ status: 'syncing', lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'remote', message: 'Downloading executable forms with their reading permissions.' });
      try {
        for (const item of items) {
          this.assertRuntimeContext();
          const session = await this.publicFormAccess.resumeFormAccess(item.id);
          this.assertRuntimeContext();
          const definition = await this.publicFormAccess.fetchFormDefinition(item.id, session.formReadToken);
          this.assertRuntimeContext();
          this.assertDefinitionVersion(definition, session);
          await this.cacheFormDefinition(definition);
        }
      } catch (error) {
        this.pushSyncState({ status: 'error', lastSyncAt: this.syncStateSubject.value.lastSyncAt,
          source: 'remote', message: 'Some forms could not be downloaded. Previously completed downloads remain available while their reading permissions are valid.' });
        throw error;
      }
    }
    this.assertRuntimeContext();
    this.pushSyncState({ status: 'ready', lastSyncAt: new Date().toISOString(), source: 'cache',
      message: `Downloaded ${items.length} executable forms. Offline access lasts only while the reading permission is valid in this browser session.` });
    return items.length;
  }

  /** Cached definitions are not credentials: a current reading permission is always required. */
  async loadFormDefinition(formId: string, entryCode?: string): Promise<PublicFormDefinition> {
    return (await this.loadFormDefinitionWithAccess(formId, entryCode)).definition;
  }

  /** Return the exact permission used to read the fields, even if another opening replaces the cache. */
  async loadFormDefinitionWithAccess(formId: string, entryCode?: string): Promise<PublicFormDefinitionAccess> {
    this.assertRuntimeContext();
    const session = await this.publicFormAccess.resumeFormAccess(formId, entryCode);
    this.assertRuntimeContext();
    if (!this.isBrowserOnline()) {
      let definition: PublicFormDefinition;
      try {
        const cached = await this.withPouchRetry(
          (database) => database.get(this.definitionDocId(formId)),
        );
        if (cached.type !== 'public-form-definition' || cached.definition?.formId !== formId || !Array.isArray(cached.definition.formlyFields)) {
          throw new Error('Invalid cached definition.');
        }
        definition = cached.definition;
      } catch {
        throw new Error('This form has not been downloaded. Connect to the network and download it before opening it offline.');
      }
      this.assertRuntimeContext();
      this.assertDefinitionVersion(definition, session);
      return { definition, accessSession: session };
    }
    const definition = await this.publicFormAccess.fetchFormDefinition(formId, session.formReadToken);
    this.assertRuntimeContext();
    this.assertDefinitionVersion(definition, session);
    try {
      await this.cacheFormDefinition(definition);
    } catch (error) {
      this.logger.warn('The form was loaded but its offline copy could not be stored.', { formId, error }, 'FormCatalog');
    }
    this.assertRuntimeContext();
    return { definition, accessSession: session };
  }

  private assertDefinitionVersion(definition: PublicFormDefinition, session: PublicFormAccessSession): void {
    if (definition.formId !== session.formId || !session.publicationVersionId
      || definition.publicationVersionId !== session.publicationVersionId) {
      throw new Error('The form definition does not match the permission\'s publication version. Connect and reopen this form before starting a new capture; existing answers were not changed.');
    }
  }

  private definitionDocId(formId: string): string {
    return `form-definition:${encodeURIComponent(this.formsBaseUrl ?? '')}:${encodeURIComponent(this.configService.getConsumerAppId())}:${encodeURIComponent(formId)}`;
  }

  private async cacheFormDefinition(definition: PublicFormDefinition): Promise<void> {
    await this.withPouchRetry(async (database) => {
      const _id = this.definitionDocId(definition.formId);
      let _rev: string | undefined;
      try {
        _rev = (await database.get(_id))._rev;
      } catch (error: any) {
        if (error?.status !== 404) throw error;
      }
      await database.put({ _id, ...(_rev ? { _rev } : {}), type: 'public-form-definition', definition });
    });
  }

  private async fetchCatalogFromLocal(options: FormCatalogRefreshOptions): Promise<FormCatalogItem[]> {
    const assetPath = `${options.source?.localAssetPath ?? ''}`.trim();
    if (!assetPath) {
      throw new Error('Local forms asset path is not configured.');
    }

    this.pushSyncState({
      status: 'syncing',
      lastSyncAt: this.syncStateSubject.value.lastSyncAt,
      source: 'local',
      message: 'Fetching forms catalog from local asset.',
    });

    try {
      const payload = await firstValueFrom(this.http.get<FormsResponse | FormRecord[]>(assetPath));
      const items = this.extractRecords(payload)
        .filter((record) => this.matchesProjectFilter(this.resolveProjectId(record), options.projectId))
        .filter((record) => this.matchesFormIdFilter(this.normalizeId(record._id ?? record.id), options.formId))
        .map((record) => this.mapFormRecord(record))
        .filter((item): item is FormCatalogItem => !!item)
        .sort((a, b) => a.title.localeCompare(b.title));

      if (this.shouldPersistToCache(options)) {
        try {
          await this.upsertMany(items);
        } catch (cacheError) {
          this.logger.warn('Form catalog cache upsert failed. Continuing without blocking fetch.', { cacheError }, 'FormCatalog');
        }
      }

      const nowIso = new Date().toISOString();
      this.pushSyncState({
        status: 'ready',
        lastSyncAt: nowIso,
        source: 'local',
        message: `Catalog refreshed (${items.length} forms).`,
      });
      return items;
    } catch (error: any) {
      this.pushSyncState({
        status: 'error',
        lastSyncAt: this.syncStateSubject.value.lastSyncAt,
        source: 'local',
        message: error?.message ?? 'Failed to fetch local forms catalog.',
      });
      throw error;
    }
  }

  private extractRecords(payload: FormsResponse | FormRecord[] | null | undefined): FormRecord[] {
    if (!payload) {
      return [];
    }
    if (Array.isArray(payload)) {
      return payload;
    }

    const listKeys: Array<keyof FormsResponse> = ['documents', 'forms', 'userForms', 'items', 'data', 'results'];
    for (const key of listKeys) {
      const value = payload[key];
      if (Array.isArray(value)) {
        return value;
      }
    }

    const singleKeys: Array<keyof FormsResponse> = ['existingForm', 'document'];
    for (const key of singleKeys) {
      const value = payload[key];
      if (value && typeof value === 'object') {
        return [value as FormRecord];
      }
    }

    return [];
  }

  private matchesProjectFilter(value: string, projectId?: string): boolean {
    if (!projectId) {
      return true;
    }
    return this.normalizeComparable(value) === this.normalizeComparable(projectId);
  }

  private matchesFormIdFilter(value: string, formId?: string): boolean {
    if (!formId) {
      return true;
    }
    return `${value}` === `${formId}`;
  }

  private mapFormRecord(record: FormRecord): FormCatalogItem | null {
    const id = this.normalizeId(record._id ?? record.id);
    if (!id) {
      return null;
    }

    const formlyFields = this.sanitizeFormlyFields(Array.isArray(record.fields) ? record.fields : []);
    const title = `${record.title ?? record.filename ?? id}`.trim() || id;
    const description = `${record.description ?? ''}`.trim();
    const projectId = this.resolveProjectId(record);
    const updatedAt = `${record.updatedAt ?? ''}`.trim() || new Date().toISOString();
    const publicUrl = `${record.publicUrl ?? ''}`.trim() || undefined;
    const sharedLinkEnabled = record.sharedLinkEnabled === true;
    const visibleInCatalog = record.visibleInCatalog !== false;
    const sourceHash = this.computeSourceHash({
      _id: id,
      title,
      projectId,
      description,
      fields: formlyFields,
      publicUrl: publicUrl ?? '',
      sharedLinkEnabled,
      visibleInCatalog,
      __v: record.__v,
    });

    return {
      id,
      title,
      description,
      projectId,
      formlyFields,
      updatedAt,
      sourceHash,
      publicUrl,
      sharedLinkEnabled,
      visibleInCatalog,
    };
  }

  private resolveSourceMode(options: FormCatalogRefreshOptions): FormCatalogSourceMode {
    return options.source?.mode === 'local' ? 'local' : 'api';
  }

  private pushSyncState(state: FormCatalogSyncState): void {
    this.syncStateSubject.next(state);
    this.logger.debug('Catalog sync state changed.', state, 'FormCatalog');
  }

  private normalizeId(rawId: FormRecord['_id'] | FormRecord['id']): string {
    if (typeof rawId === 'string' || typeof rawId === 'number') {
      return `${rawId}`;
    }
    if (rawId && typeof rawId === 'object' && typeof (rawId as FormObjectId).$oid === 'string') {
      return `${(rawId as FormObjectId).$oid}`;
    }
    return '';
  }

  private resolveProjectId(record: FormRecord): string {
    return `${record.projectId ?? record.project_id ?? ''}`.trim();
  }

  private sanitizeFormlyFields(fields: FormlyFieldConfig[]): FormlyFieldConfig[] {
    return fields.map((field) => this.sanitizeFormlyField(field));
  }

  private sanitizeFormlyField(field: FormlyFieldConfig): FormlyFieldConfig {
    const copy: FormlyFieldConfig = { ...(field ?? {}) };
    copy.validators = this.sanitizeValidatorBag(copy.validators);
    copy.asyncValidators = this.sanitizeValidatorBag(copy.asyncValidators);

    if (Array.isArray(copy.fieldGroup)) {
      copy.fieldGroup = copy.fieldGroup.map((child) => this.sanitizeFormlyField(child));
    }

    if (copy.fieldArray && typeof copy.fieldArray === 'object') {
      copy.fieldArray = this.sanitizeFormlyField(copy.fieldArray as FormlyFieldConfig);
    }

    return copy;
  }

  private sanitizeValidatorBag(
    value: FormlyFieldConfig['validators'] | FormlyFieldConfig['asyncValidators'],
  ): FormlyFieldConfig['validators'] | FormlyFieldConfig['asyncValidators'] | undefined {
    if (!value || typeof value !== 'object') {
      return value;
    }

    const normalized: Record<string, unknown> = {};
    for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'validation') {
        const list = Array.isArray(candidate)
          ? candidate
            .map((item) => this.normalizeValidatorCandidate('', item))
            .filter((item) => item != null)
          : [];
        if (list.length > 0) {
          normalized['validation'] = list;
        }
        continue;
      }

      const normalizedCandidate = this.normalizeValidatorCandidate(key, candidate);
      if (normalizedCandidate == null) {
        continue;
      }
      normalized[key] = normalizedCandidate;
    }

    return Object.keys(normalized).length > 0
      ? (normalized as FormlyFieldConfig['validators'] | FormlyFieldConfig['asyncValidators'])
      : undefined;
  }

  private normalizeValidatorCandidate(name: string, candidate: unknown): unknown {
    if (candidate == null || candidate === false) {
      return undefined;
    }

    if (candidate === true) {
      return name || undefined;
    }

    const candidateType = typeof candidate;
    if (candidateType === 'string' || candidateType === 'function') {
      return candidate;
    }

    if (candidateType !== 'object') {
      return undefined;
    }

    if (Array.isArray(candidate)) {
      return candidate;
    }

    const asObject = candidate as Record<string, unknown>;
    if (asObject['name'] || asObject['expression'] || asObject['validation']) {
      return asObject;
    }

    // Some exported forms use { message: '...' } for validators.<name>.
    // Convert them to validator-name string so Formly can resolve registered validators.
    return name || undefined;
  }

  private async upsertMany(items: FormCatalogItem[], replaceScope?: FormCatalogRefreshOptions): Promise<void> {
    if (!items.length && !replaceScope) {
      return;
    }

    await this.withPouchRetry(async (localPouchDB) => {
      const docs: CatalogDoc[] = [];
      for (const item of items) {
        const _id = this.buildDocId(item.id);
        try {
          const existing = await localPouchDB.get(_id);
          docs.push({
            ...this.toCatalogDoc(item),
            _id,
            _rev: existing?._rev,
          });
        } catch (error: any) {
          if (error?.status !== 404) {
            throw error;
          }
          docs.push({
            ...this.toCatalogDoc(item),
            _id,
          });
        }
      }
      // A successful remote listing is a snapshot of the requested scope.
      // Keep other projects and executable offline definitions untouched.
      if (replaceScope) {
        const retainedIds = new Set(docs.map(doc => doc._id));
        const existing = await localPouchDB.allDocs({ include_docs: true });
        for (const { doc } of existing.rows) {
          if (doc?.type === 'questionnaire' && !retainedIds.has(doc._id)
            && this.matchesProjectFilter(doc.projectId, replaceScope.projectId)
            && this.matchesFormIdFilter(doc.formId, replaceScope.formId)) {
            docs.push({ ...doc, _deleted: true } as CatalogDoc & { _deleted: true });
          }
        }
      }
      if (!docs.length) return;
      const results = await localPouchDB.bulkDocs(docs);
      if (results.some((result) => 'error' in result && result.error)) {
        throw new Error('Some catalog records could not be stored locally.');
      }
    });
  }

  private async listFromCache(options: FormCatalogRefreshOptions): Promise<FormCatalogItem[]> {
    if (!(await this.localCatalogDbExists())) {
      return [];
    }

    const fromProject = await this.listByProject(options.projectId);
    const filteredByForm = options.formId
      ? fromProject.filter((item) => this.matchesFormIdFilter(item.id, options.formId))
      : fromProject;

    return filteredByForm.sort((a, b) => a.title.localeCompare(b.title));
  }

  private async ensurePouchDB(): Promise<void> {
    this.assertRuntimeContext();
    if (this.localPouchDB) {
      return;
    }
    if (!this.localCatalogDbName) {
      throw new Error('PouchDB local catalog name is not configured.');
    }

    if (!this.initPromise) {
      this.initPromise = (async () => {
        const { default: PouchDBConstructor } = await import('pouchdb');
        this.localPouchDB = new PouchDBConstructor<CatalogDocument>(this.localCatalogDbName!);
      })().finally(() => { this.initPromise = null; });
    }
    await this.initPromise;
  }

  private async getLocalPouchDB(): Promise<PouchDB.Database<CatalogDocument> | null> {
    try {
      await this.ensurePouchDB();
      return this.localPouchDB;
    } catch (error) {
      this.logger.error('Form catalog PouchDB initialization failed.', { error }, 'FormCatalog');
      return null;
    }
  }

  private async withPouchRetry<T>(operation: (localPouchDB: PouchDB.Database<CatalogDocument>) => Promise<T>): Promise<T> {
    const localPouchDB = await this.getLocalPouchDB();
    if (!localPouchDB) {
      throw new Error('PouchDB not initialized.');
    }

    try {
      return await operation(localPouchDB);
    } catch (error: any) {
      if (!this.isPouchConnectionClosingError(error)) {
        throw error;
      }

      await this.resetPouchConnection();
      const retryPouchDB = await this.getLocalPouchDB();
      if (!retryPouchDB) {
        throw error;
      }
      return operation(retryPouchDB);
    }
  }

  private async resetPouchConnection(): Promise<void> {
    if (this.localPouchDB?.close && typeof this.localPouchDB.close === 'function') {
      try {
        await this.localPouchDB.close();
      } catch {
        // Ignore close errors and force re-open.
      }
    }
    this.localPouchDB = null;
    this.initPromise = null;
  }

  private isPouchConnectionClosingError(error: unknown): boolean {
    const name = `${(error as any)?.name ?? ''}`.toLowerCase();
    const message = `${(error as any)?.message ?? ''}`.toLowerCase();
    return name.includes('invalidstateerror')
      || message.includes('database connection is closing')
      || message.includes('database is closed')
      || message.includes('connection is closing');
  }

  private buildDocId(formId: string): string {
    return `questionnaire:${formId}`;
  }

  private toCatalogDoc(item: FormCatalogItem): CatalogDoc {
    return {
      _id: this.buildDocId(item.id),
      type: 'questionnaire',
      formId: item.id,
      title: item.title,
      projectId: item.projectId,
      description: item.description,
      formlyFields: item.formlyFields ?? [],
      updatedAt: item.updatedAt,
      sourceHash: item.sourceHash,
      publicUrl: item.publicUrl,
      sharedLinkEnabled: item.sharedLinkEnabled,
      visibleInCatalog: item.visibleInCatalog,
    };
  }

  private toCatalogItem(doc: CatalogDoc): FormCatalogItem {
    return {
      id: doc.formId,
      title: doc.title,
      description: doc.description,
      projectId: doc.projectId,
      formlyFields: this.sanitizeFormlyFields(Array.isArray(doc.formlyFields) ? doc.formlyFields : []),
      updatedAt: doc.updatedAt,
      sourceHash: doc.sourceHash,
      publicUrl: doc.publicUrl,
      sharedLinkEnabled: doc.sharedLinkEnabled,
      visibleInCatalog: doc.visibleInCatalog,
    };
  }

  private normalizeComparable(value: unknown): string {
    return `${value ?? ''}`.trim().toLowerCase();
  }

  private computeSourceHash(value: unknown): string {
    const serialized = JSON.stringify(value ?? {});
    let hash = 0;
    for (let i = 0; i < serialized.length; i += 1) {
      hash = ((hash << 5) - hash) + serialized.charCodeAt(i);
      hash |= 0;
    }
    return `h${Math.abs(hash)}`;
  }

  private shouldPersistToCache(options: FormCatalogRefreshOptions): boolean {
    return options.persistToCache === true;
  }

  private interpolateFormIdPath(pathTemplate: string, formId: string): string {
    return pathTemplate.includes(':id')
      ? pathTemplate.replace(':id', encodeURIComponent(formId))
      : `${pathTemplate.replace(/\/+$/, '')}/${encodeURIComponent(formId)}`;
  }

  private async localCatalogDbExists(): Promise<boolean> {
    this.assertRuntimeContext();
    if (this.localPouchDB) {
      return true;
    }
    if (!this.localCatalogDbName) {
      return false;
    }
    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') {
      // If database enumeration is unavailable, preserve previous behavior.
      return true;
    }

    try {
      const databases = await indexedDB.databases();
      const pouchName = `pouch_${this.localCatalogDbName}`;
      return databases.some((db) => {
        const name = `${db?.name ?? ''}`;
        return name === this.localCatalogDbName || name === pouchName;
      });
    } catch {
      return true;
    }
  }

  private isBrowserOnline(): boolean {
    if (typeof navigator === 'undefined') {
      return true;
    }
    return navigator.onLine;
  }

  private assertRuntimeContext(): void {
    if (publicRuntimeContextKey(getPublicRuntimeContext(this.configService)) !== this.runtimeContextKey) {
      throw new Error('The catalog destination changed. Recreate the service before using another API or consumer.');
    }
  }
}
