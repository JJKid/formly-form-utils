import { serializeFormlyResponses } from 'formly-form-utils/core';
import {pouchStorage} from './pouch-storage';
import {openDocuments,type Documents,type Stored,type Receipt} from './documents';
import { Injectable, OnDestroy } from '@angular/core';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { BehaviorSubject, distinctUntilChanged, switchMap } from 'rxjs';

import { ConfigService } from './config.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { PublicFormAccessService } from './public-form-access.service';
import { getPublicRuntimeContext, publicRuntimeContextKey, PublicRuntimeContext } from './public-runtime-context';

const CONFIRMED_BODY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface FormAnswersSyncState {
  status: 'idle' | 'syncing' | 'paused' | 'error';
  lastEventAt: string | null;
  online?: boolean;
  message?: string;
}

interface StoredAnswerSyncMetadata {
  publicationVersionId?: string;
  responseSubmissionToken?: string;
  responseSubmissionExpiresAt?: string;
  accessSource?: 'catalog' | 'shared-link';
  syncStatus: 'pending' | 'synced' | 'error';
  syncedAt?: string;
  storedId?: string;
  lastError?: string;
  lastSubmissionAttemptAt?: string;
}

/**
 * Local public-answer document stored in PouchDB.
 * It is different from the original form document fetched from the backend:
 * this entity stores the respondent payload plus local sync bookkeeping.
 */
interface StoredPublicFormAnswers extends StoredAnswerSyncMetadata {
  _id: string;
  _rev?: string;
  type: 'public-form-answer';
  formId?: string;
  formFilename: string;
  formAnswers?: unknown;
  submittedAt: string;
  destination?: PublicRuntimeContext;
  bodyRemovedAt?: string;
  submissionAccessKey?: string;
}

interface PublicAnswerSyncItem {
  localId: string | null;
  storedId: string;
  formId: string;
  formFilename: string;
  submittedAt: string;
}

interface PublicAnswerSyncResponse {
  storedCount?: number;
  items?: PublicAnswerSyncItem[];
}

export interface PublicAnswerSubmitResult {
  localId: string;
  localRevision: string;
  delivery: 'synced' | 'stored-local' | 'sync-error';
  message: string;
  syncState: FormAnswersSyncState;
}

@Injectable({
  providedIn: 'root',
})
export class FormAnswersService implements OnDestroy {
  private destroyed = false;
  private readonly requests = new Set<AbortController>();
  private readonly onlineListener = () => {
    this.pushSyncState({ online: true, message: 'Network available. Sync resumed.' });
    void this.flushPendingAnswers().catch(error => this.logger.error('Answer sync failed.', { error }, 'FormAnswers'));
  };
  private readonly offlineListener = () => this.pushSyncState({ online: false, status: 'paused', message: 'Offline mode. Answers stay local.' });
  private localPouchDB: Documents<StoredPublicFormAnswers> | null = null;
  private initPromise: Promise<void> | null = null;
  private storageContext?: PublicRuntimeContext;
  private flushPromise: Promise<void> | null = null;
  private readonly syncStateSubject = new BehaviorSubject<FormAnswersSyncState>({
    status: 'idle',
    lastEventAt: null,
    online: this.isBrowserOnline(),
    message: 'Waiting for answer sync activity.',
  });

  readonly syncState$ = this.syncStateSubject.asObservable();

  constructor(
    private readonly configService: ConfigService,
    private readonly endpointsService: PublicRuntimeEndpointsService,
    private readonly logger: FormlyRuntimeLoggerService,
    private readonly publicFormAccess: PublicFormAccessService,
  ) {
    this.bindConnectivityListeners();
    if(typeof window!=='undefined')this.retryTimer=setInterval(()=>{
      if(this.isBrowserOnline() && this.syncStateSubject.value.status==='error')
        void this.flushPendingAnswers().catch(error=>this.logger.warn('Retry pending',error));
    },30000);
    void this.ensurePouchDB().then(() => this.flushPendingAnswers()).catch((error) => {
      this.logger.error('Form answers storage initialization failed.', { error }, 'FormAnswers');
      this.pushSyncState({
        status: 'error',
        message: 'Answer storage could not be initialized.',
      });
    });
  }

  async addPublicFormAnswers(
    formFilename: string,
    formAnswers: unknown,
    options?: {
      publicationVersionId?: string;
      responseSubmissionToken?: string;
      responseSubmissionExpiresAt?: string;
      accessSource?: 'catalog' | 'shared-link';
    },
  ): Promise<PublicAnswerSubmitResult> {
    return this.persistPublicFormAnswers({
      formFilename,
      formAnswers,
      publicationVersionId: options?.publicationVersionId,
      responseSubmissionToken: options?.responseSubmissionToken,
      responseSubmissionExpiresAt: options?.responseSubmissionExpiresAt,
      accessSource: options?.accessSource,
    });
  }

  /** Observe the durable receipt, never infer success from the connectivity flag. */
  deliveryFor(localId:string) {
    return this.syncState$.pipe(switchMap(async () => {
      const database=await this.getLocalPouchDB();
      const document=await database.get(localId);
      this.assertDestination(document);
      return this.captureResult(document).delivery;
    }), distinctUntilChanged());
  }

  async submit(formId:string,payload:unknown,permission:import('formly-form-utils/core').CapturePermission, fields: FormlyFieldConfig[] = []){
    return this.addPublicFormAnswersFromFormly(formId,payload,fields,permission);
  }

  async addPublicFormAnswersFromFormly(
    formIdentifier: string,
    payload: unknown,
    fields: FormlyFieldConfig[] = [],
    options?: {
      publicationVersionId?: string;
      responseSubmissionToken?: string;
      responseSubmissionExpiresAt?: string;
      accessSource?: 'catalog' | 'shared-link';
    },
  ): Promise<PublicAnswerSubmitResult> {
    // An empty value is missing, not a platform-specific negative answer.
    const normalizedPayload = serializeFormlyResponses(this.asRecord(payload), fields);
    return this.persistPublicFormAnswers({
      formId: formIdentifier,
      formFilename: formIdentifier,
      formAnswers: normalizedPayload,
      publicationVersionId: options?.publicationVersionId,
      responseSubmissionToken: options?.responseSubmissionToken,
      responseSubmissionExpiresAt: options?.responseSubmissionExpiresAt,
      accessSource: options?.accessSource,
    });
  }

  async flushPendingAnswers(): Promise<void> {
    if (this.destroyed) return;
    if (this.flushPromise) {
      return this.flushPromise;
    }

    this.flushPromise = this.doFlushPendingAnswers().finally(() => {
      this.flushPromise = null;
    });

    return this.flushPromise;
  }

  getSyncStateSnapshot(): FormAnswersSyncState {
    return this.syncStateSubject.value;
  }

  /** Restores the durable capture receipt for this permission after navigation or reload. */
  async getPublicCapture(formId: string, responseSubmissionToken: string): Promise<PublicAnswerSubmitResult | null> {
    const database = await this.getLocalPouchDB();
    const id = await this.captureDocumentId(formId, responseSubmissionToken);
    if (!id) return null;
    const doc = await this.findCaptureDocument(database, id);
    if (!doc) return null;
    this.assertDestination(doc);
    return this.captureResult(doc);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearInterval(this.retryTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineListener);
      window.removeEventListener('offline', this.offlineListener);
    }
    this.requests.forEach(request => request.abort());
    void Promise.resolve(this.initPromise).then(() => this.flushPromise)
      .finally(() => this.localPouchDB?.close()).catch(() => undefined);
  }

  /**
   * Always persists the answer locally first and then attempts an immediate sync.
   * The returned delivery state reflects the latest local sync status after that attempt.
   */
  private async persistPublicFormAnswers(input: {
    formId?: string;
    formFilename: string;
    formAnswers: unknown;
    publicationVersionId?: string;
    responseSubmissionToken?: string;
    responseSubmissionExpiresAt?: string;
    accessSource?: 'catalog' | 'shared-link';
  }): Promise<PublicAnswerSubmitResult> {
    const localPouchDB = await this.getLocalPouchDB();
    const captureId = await this.captureDocumentId(input.formId ?? input.formFilename, input.responseSubmissionToken);
    this.assertCurrentContext();
    const existingCapture = captureId ? await this.findCaptureDocument(localPouchDB, captureId) : null;
    if (existingCapture) {
      this.assertDestination(existingCapture);
      return this.captureResult(existingCapture);
    }
    const permission = this.publicFormAccess.getPublicFormAccessSession(input.formId ?? input.formFilename);
    const publicationVersionId = input.publicationVersionId
      ?? (permission?.responseSubmissionToken === input.responseSubmissionToken ? permission?.publicationVersionId : undefined);
    const document: StoredPublicFormAnswers = {
      // One capture per permission, including across tabs. A new response requires a new access session.
      _id: captureId ?? `formAnswers:${crypto.randomUUID()}`,
      type: 'public-form-answer',
      formId: input.formId,
      formFilename: input.formFilename,
      formAnswers: input.formAnswers,
      publicationVersionId,
      submittedAt: new Date().toISOString(),
      responseSubmissionToken: `${input.responseSubmissionToken ?? ''}`.trim() || undefined,
      responseSubmissionExpiresAt: `${input.responseSubmissionExpiresAt ?? ''}`.trim() || undefined,
      accessSource: input.accessSource,
      syncStatus: 'pending',
      destination: { ...this.storageContext! },
      submissionAccessKey: captureId ?? undefined,
    };

    let result: Receipt;
    try {
      result = await localPouchDB.put(document);
    } catch (error: any) {
      if (error?.status !== 409 || !captureId) throw error;
      const existing = await localPouchDB.get(captureId);
      this.assertDestination(existing);
      // Never overwrite an earlier payload whose confirmation may have been lost.
      return this.captureResult(existing);
    }

    this.pushSyncState({
      status: 'paused',
      message: 'Answer stored locally. Sync scheduled.',
    });

    let latestDoc: StoredPublicFormAnswers;
    try {
      // A flush already in flight may have taken its snapshot before this capture existed.
      if (this.flushPromise) await this.flushPromise;
      await this.flushPendingAnswers();
      latestDoc = await localPouchDB.get(result.id);
    } catch {
      // The initial write succeeded. Do not tell the caller to create another capture.
      const message = 'The answer was stored locally, but its delivery status could not be checked. Retry sync with the existing capture.';
      this.pushSyncState({ status: 'error', message });
      return { localId: result.id, localRevision: result.rev, delivery: 'sync-error',
        message, syncState: this.getSyncStateSnapshot() };
    }
    const syncState = this.getSyncStateSnapshot();
    if (latestDoc.syncStatus === 'synced') {
      return {
        localId: result.id,
        localRevision: latestDoc._rev ?? result.rev,
        delivery: 'synced',
        message: 'Answer stored locally and synced with the BFF.',
        syncState,
      };
    }

    if (latestDoc.syncStatus === 'error') {
      return {
        localId: result.id,
        localRevision: latestDoc._rev ?? result.rev,
        delivery: 'sync-error',
        message: latestDoc.lastError || syncState.message || 'Answer stored locally but BFF sync failed.',
        syncState,
      };
    }

    return {
      localId: result.id,
      localRevision: latestDoc._rev ?? result.rev,
      delivery: 'stored-local',
      message: syncState.message || 'Answer stored locally. Sync is still pending.',
      syncState,
    };
  }

  /**
   * Reads pending public answers from local PouchDB and sends them to the backend.
   * This is application-level synchronization, not native PouchDB replication.
   */
  private async doFlushPendingAnswers(): Promise<void> {
    const localPouchDB = await this.getLocalPouchDB();
    const allDocs = await localPouchDB.list();
    const compactedReceipts: string[] = [];
    for (const doc of allDocs) {
      const syncedAt = typeof doc?.syncedAt === 'string' ? Date.parse(doc.syncedAt) : NaN;
      if (doc?.type === 'public-form-answer' && doc.syncStatus === 'synced' && doc.storedId
        && doc.destination && publicRuntimeContextKey(doc.destination) === publicRuntimeContextKey(this.storageContext!)
        && Number.isFinite(syncedAt) && syncedAt <= Date.now() - CONFIRMED_BODY_RETENTION_MS
        && ('formAnswers' in doc || !doc.bodyRemovedAt)) {
        if ('formAnswers' in doc) {
          const { formAnswers: _confirmedBody, bodyRemovedAt: _removedAt, ...receipt } = doc;
          await localPouchDB.put(receipt);
        }
        compactedReceipts.push(doc._id);
      }
    }
    if (compactedReceipts.length) {
      // Removing a property creates a revision; compaction removes its old body.
      // Mark completion only afterwards so a failed compaction is retried.
      await localPouchDB.compact();
      for (const id of compactedReceipts) {
        const receipt = await localPouchDB.get(id);
        await localPouchDB.put({ ...receipt, bodyRemovedAt: new Date().toISOString() });
      }
    }
    const retentionNotice = compactedReceipts.length ? ` Removed ${compactedReceipts.length} confirmed answer bodies after 7 days; receipts and pending answers were kept.` : '';
    const bffBaseUrl = this.storageContext!.apiBaseUrl;
    if (!bffBaseUrl) {
      this.pushSyncState({
        status: 'paused',
        message: `No BFF configured. Answers stay local.${retentionNotice}`,
      });
      return;
    }

    if (!this.isBrowserOnline()) {
      this.pushSyncState({
        status: 'paused',
        online: false,
        message: `Offline mode. Pending answers remain local.${retentionNotice}`,
      });
      return;
    }

    const pendingDocs = await this.listPendingDocuments(localPouchDB);
    if (pendingDocs.length === 0) {
      this.pushSyncState({
        status: 'paused',
        message: `No pending answers to sync.${retentionNotice}`,
      });
      return;
    }

    this.pushSyncState({
      status: 'syncing',
      message: `Syncing ${pendingDocs.length} pending answers.`,
    });

    let syncedCount = 0;
    let lastError: string | undefined;
    for (const group of this.groupPendingDocuments(pendingDocs)) {
      if (this.destroyed) break;
      let currentGroup = group;
      try {
        currentGroup.forEach(doc => this.assertDestination(doc));
        currentGroup = await this.ensureValidSubmissionAccess(localPouchDB, group);
        // Persist attempt identity before HTTP: a lost reply may still mean the server stored it.
        currentGroup = await Promise.all(currentGroup.map(async doc => {
          const attempted = { ...doc, lastSubmissionAttemptAt: doc.lastSubmissionAttemptAt ?? new Date().toISOString() };
          const receipt = await localPouchDB.put(attempted);
          return { ...attempted, _rev: receipt.rev };
        }));
        const response = await this.postPendingAnswers(bffBaseUrl, currentGroup);
        const receipts = Array.isArray(response?.items) ? response.items : [];
        for (const doc of currentGroup) {
          const matches = receipts.filter(item => item?.localId === doc._id && typeof item.storedId === 'string' && item.storedId.trim());
          if (matches.length === 1) {
            await this.markDocumentSynced(localPouchDB, doc, matches[0].storedId);
            syncedCount++;
          } else {
            lastError = 'The backend did not confirm this answer. Retry with the same localId.';
            await this.markDocumentError(localPouchDB, doc, lastError);
          }
        }
      } catch (error: unknown) {
        lastError = error instanceof Error ? error.message : 'Public answer sync failed.';
        this.logger.error('Public answer sync failed.', { message: lastError }, 'FormAnswers');
        for (const doc of currentGroup) await this.markDocumentError(localPouchDB, doc, lastError);
      }
    }
    this.pushSyncState({ status: lastError ? 'error' : 'paused',
      message: `${lastError ?? `Synced ${syncedCount} answers with the BFF.`}${retentionNotice}` });
  }

  /**
   * Sends one batch of pending answers that share the same public access credential.
   * The backend revalidates that credential before persisting to CouchDB.
   */
  private async postPendingAnswers(
    bffBaseUrl: string,
    pendingDocs: StoredPublicFormAnswers[],
  ): Promise<PublicAnswerSyncResponse> {
    const responseSubmissionToken = `${pendingDocs[0]?.responseSubmissionToken ?? ''}`.trim();
    pendingDocs.forEach(doc => this.assertDestination(doc));
    const endpoints = await this.endpointsService.getEndpoints();
    pendingDocs.forEach(doc => this.assertDestination(doc));
    if (bffBaseUrl !== this.storageContext?.apiBaseUrl) throw new Error('Answer destination does not match the configured runtime. The capture was kept locally.');
    const endpoint = `${bffBaseUrl}${endpoints.submitFormAnswers}`;
    if (!responseSubmissionToken) {
      throw new Error('Public answer sync requires responseSubmissionToken.');
    }

    const body: Record<string, unknown> = {
      answers: pendingDocs.map((doc) => ({
        localId: doc._id,
        formId: doc.formId,
        formFilename: doc.formFilename,
        formAnswers: doc.formAnswers,
        submittedAt: doc.submittedAt,
      })),
    };

    return this.fetchJsonWithAuth(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${responseSubmissionToken}`,
      },
      body: JSON.stringify(body),
    });

  }

  private async ensureValidSubmissionAccess(
    localPouchDB: Documents<StoredPublicFormAnswers>,
    pendingDocs: StoredPublicFormAnswers[],
  ): Promise<StoredPublicFormAnswers[]> {
    const first = pendingDocs[0];
    const expiresAt = new Date(`${first?.responseSubmissionExpiresAt ?? ''}`).getTime();
    if (Number.isFinite(expiresAt) && expiresAt > Date.now()) {
      return pendingDocs;
    }
    if (pendingDocs.some(doc => doc.lastSubmissionAttemptAt)) {
      throw new Error('The permission expired after a submission attempt. Keep this capture and ask the survey owner to verify receipt before opening a new access session; resending under another session could duplicate it.');
    }

    if (first?.accessSource !== 'catalog' || !first.formId) {
      throw new Error('The response submission permission expired. Open the shared link again to continue.');
    }

    if (!first.publicationVersionId || pendingDocs.some(doc => doc.publicationVersionId !== first.publicationVersionId)) {
      throw new Error('The original publication version is unknown. Keep this capture and ask the survey owner to review it; it cannot be sent under a new permission automatically.');
    }

    const session = await this.publicFormAccess.openCatalogForm(first.formId, first.publicationVersionId);
    this.assertCurrentContext();
    const refreshedDocs: StoredPublicFormAnswers[] = [];
    for (const doc of pendingDocs) {
      const refreshed: StoredPublicFormAnswers = {
        ...doc,
        responseSubmissionToken: session.responseSubmissionToken,
        submissionAccessKey: await this.captureDocumentId(doc.formId ?? doc.formFilename, session.responseSubmissionToken) ?? undefined,
        responseSubmissionExpiresAt: session.responseSubmissionExpiresAt,
        accessSource: session.accessSource,
        syncStatus: 'pending',
        lastError: undefined,
      };
      const result = await localPouchDB.put(refreshed);
      refreshedDocs.push({ ...refreshed, _rev: result.rev });
    }
    return refreshedDocs;
  }

  private async ensurePouchDB(): Promise<void> {
    this.assertCurrentContext();
    if (this.localPouchDB) {
      return;
    }

    const pouchDBConfig = this.configService.getPouchDBConfig();
    if (typeof pouchDBConfig?.localAnswersStoreName !== 'string' || !pouchDBConfig.localAnswersStoreName.trim()) {
      throw new Error('PouchDB localAnswersStoreName configuration not found.');
    }

    if (!this.initPromise) {
      this.initPromise = (async () => {
        const storage=this.configService.getPouchDBConfig()?.adapter ?? pouchStorage;
        this.localPouchDB = await openDocuments<StoredPublicFormAnswers>(storage,`${pouchDBConfig.localAnswersStoreName}:${publicRuntimeContextKey(this.storageContext!)}`);
      })().finally(() => { this.initPromise = null; });
    }

    await this.initPromise;
    this.assertCurrentContext();
  }

  private async getLocalPouchDB(): Promise<Documents<StoredPublicFormAnswers>> {
    await this.ensurePouchDB();
    if (!this.localPouchDB) {
      throw new Error('PouchDB not initialized.');
    }
    return this.localPouchDB;
  }

  private async listPendingDocuments(localPouchDB: Documents<StoredPublicFormAnswers>): Promise<StoredPublicFormAnswers[]> {
    const result = await localPouchDB.list();
    return result
      .filter((doc): doc is Stored<StoredPublicFormAnswers> => !!doc && doc.type === 'public-form-answer')
      .filter((doc) => doc.syncStatus !== 'synced');
  }

  private async markDocumentSynced(localPouchDB: Documents<StoredPublicFormAnswers>, doc: StoredPublicFormAnswers, storedId: string | null): Promise<void> {
    const current = await localPouchDB.get(doc._id);
    await localPouchDB.put({
      ...current,
      syncStatus: 'synced',
      syncedAt: new Date().toISOString(),
      storedId: storedId ?? doc.storedId,
      lastError: undefined,
      responseSubmissionToken: undefined,
    });
  }

  private async markDocumentError(localPouchDB: Documents<StoredPublicFormAnswers>, doc: StoredPublicFormAnswers, message: string): Promise<void> {
    const current = await localPouchDB.get(doc._id);
    if (current.syncStatus === 'synced') return;
    await localPouchDB.put({
      ...current,
      syncStatus: 'error',
      lastError: message,
    });
  }

  private async fetchJsonWithAuth(url: string, options: RequestInit): Promise<PublicAnswerSyncResponse> {
    const authAdapter = this.configService.getAuthAdapter();
    const headers = new Headers(options.headers ?? {});
    const bearerToken = authAdapter?.getAccessToken ? await authAdapter.getAccessToken() : null;
    const csrfToken = authAdapter?.getCsrfToken ? await authAdapter.getCsrfToken() : null;
    const method = `${options.method ?? 'GET'}`.toUpperCase();
    const mutatingMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

    if (bearerToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${bearerToken}`);
    }
    if (csrfToken && mutatingMethod && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrfToken);
    }

    if (this.destroyed) throw new Error('Answer synchronization has stopped.');
    this.assertCurrentContext();
    const controller = new AbortController();
    this.requests.add(controller);
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, { ...options, headers, signal: controller.signal,
        credentials: authAdapter?.requestCredentialsPolicy ?? 'include' });
      if (response.status === 401) {
        await this.handleUnauthorized();
        throw new Error('BFF rejected the answer sync as unauthorized.');
      }
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`BFF answer sync failed: ${detail || response.statusText}`);
      }
      // Keep cancellation active until the response body, not just its headers, is read.
      return await response.json() as PublicAnswerSyncResponse;
    } finally { clearTimeout(timer); this.requests.delete(controller); }
  }

  private async handleUnauthorized(): Promise<void> {
    const authAdapter = this.configService.getAuthAdapter();
    if (authAdapter?.onUnauthorized) {
      await authAdapter.onUnauthorized();
    }
  }

  private retryTimer?:ReturnType<typeof setInterval>;
  private bindConnectivityListeners(): void {
    if (typeof window === 'undefined') {
      return;
    }

    window.addEventListener('online', this.onlineListener);
    window.addEventListener('offline', this.offlineListener);
  }

  private isBrowserOnline(): boolean {
    if (typeof navigator === 'undefined') {
      return true;
    }
    return navigator.onLine;
  }

  private pushSyncState(partial: Partial<FormAnswersSyncState>): void {
    const nextState = {
      ...this.syncStateSubject.value,
      ...partial,
      online: partial.online ?? this.isBrowserOnline(),
      lastEventAt: new Date().toISOString(),
    };
    this.syncStateSubject.next(nextState);
    this.logger.debug('Answer sync state changed.', nextState, 'FormAnswers');
  }

  private groupPendingDocuments(pendingDocs: StoredPublicFormAnswers[]): StoredPublicFormAnswers[][] {
    const grouped = new Map<string, StoredPublicFormAnswers[]>();

    for (const doc of pendingDocs) {
      const key = doc.responseSubmissionToken
        ? `response-submission:${doc.responseSubmissionToken}:${doc.formId ?? doc.formFilename}`
        : `token:missing:${doc.formId ?? doc.formFilename}`;
      const bucket = grouped.get(key) ?? [];
      bucket.push(doc);
      grouped.set(key, bucket);
    }

    // The backend accepts at most 100 captures per request.
    const batches: StoredPublicFormAnswers[][] = [];
    for (const group of grouped.values()) {
      for (let index = 0; index < group.length; index += 100) batches.push(group.slice(index, index + 100));
    }
    return batches;
  }

  private asRecord(payload: unknown): Record<string, unknown> {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      return { ...(payload as Record<string, unknown>) };
    }
    throw new Error('Form answers must be an object containing response keys and values.');
  }

  private assertCurrentContext(): void {
    const current = getPublicRuntimeContext(this.configService);
    this.storageContext ??= current;
    if (publicRuntimeContextKey(current) !== publicRuntimeContextKey(this.storageContext)) {
      throw new Error('Public runtime destination changed. Reload the application before reading or syncing answers; existing captures were kept in their original partition.');
    }
  }

  private assertDestination(doc: StoredPublicFormAnswers): void {
    this.assertCurrentContext();
    if (!doc.destination || publicRuntimeContextKey(doc.destination) !== publicRuntimeContextKey(this.storageContext!)) {
      throw new Error('This capture has a different or missing destination context. It was kept locally and will not be sent automatically.');
    }
  }

  private async captureDocumentId(formId: string, token?: string): Promise<string | null> {
    if (!token?.trim()) return null;
    // A non-secret stable identifier lets receipts survive token removal after confirmation.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([formId, token.trim()])));
    return `formAnswers:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  }

  private captureResult(doc: StoredPublicFormAnswers): PublicAnswerSubmitResult {
    return {
      localId: doc._id, localRevision: doc._rev ?? '',
      delivery: doc.syncStatus === 'synced' ? 'synced' : doc.syncStatus === 'error' ? 'sync-error' : 'stored-local',
      message: doc.syncStatus === 'synced' ? 'This capture was already confirmed by the server.' : 'This capture is already stored locally. Retry synchronization with its existing localId.',
      syncState: this.getSyncStateSnapshot(),
    };
  }

  private async findCaptureDocument(database: Documents<StoredPublicFormAnswers>, id: string): Promise<StoredPublicFormAnswers | null> {
    try { return await database.get(id); }
    catch (error: any) { if (error?.status !== 404) throw error; }
    const result = await database.list();
    const matches = result.filter((doc): doc is Stored<StoredPublicFormAnswers> =>
      !!doc && doc.type === 'public-form-answer' && doc.submissionAccessKey === id);
    if (matches.length > 1) throw new Error('More than one saved capture uses this permission. Verify the existing receipts before creating another response.');
    return matches[0] ?? null;
  }

}
