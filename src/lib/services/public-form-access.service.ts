import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { firstValueFrom } from 'rxjs';
import { PublicFormAccessSession, PublicFormDefinition } from '../interfaces/public-form-access.interface';
import { ConfigService } from './config.service';
import { PublicCatalogAccessService } from './public-catalog-access.service';
import { PublicFormAccessSessionService } from './public-form-access-session.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { getPublicRuntimeContext, publicRuntimeContextKey } from './public-runtime-context';

interface AccessSessionResponse {
  accessSession?: PublicFormAccessSession;
}

interface PublicFormRecord {
  _id?: string | number | { $oid?: string };
  id?: string | number | { $oid?: string };
  filename?: string;
  title?: string;
  description?: string;
  projectId?: string;
  publicationVersionId?: string;
  fields?: FormlyFieldConfig[];
}

interface PublicFormResponse {
  existingForm?: PublicFormRecord;
  form?: PublicFormRecord;
  document?: PublicFormRecord;
}

@Injectable({
  providedIn: 'root',
})
export class PublicFormAccessService {
  private readonly exchangeAttempts = new Map<string, string>();
  constructor(
    private readonly http: HttpClient,
    private readonly configService: ConfigService,
    private readonly publicCatalogAccessService: PublicCatalogAccessService,
    private readonly sessionService: PublicFormAccessSessionService,
    private readonly endpointsService: PublicRuntimeEndpointsService,
  ) {}

  /** Reuse a granted connection; never exchange a shared-link permission for catalog access. */
  async resumeFormAccess(formId: string, entryCode?: string): Promise<PublicFormAccessSession> {
    if (entryCode?.trim()) {
      return this.exchangeSharedLink(formId, entryCode.trim());
    }
    const session = this.sessionService.getSession(formId);
    if (session?.permissions.canReadForm && Date.parse(session.formReadExpiresAt) > Date.now()) {
      return session;
    }
    if (session?.accessSource === 'shared-link') {
      throw new Error('The shared-link reading permission expired. Request a new link to reopen the form.');
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('An unexpired reading permission is required to open a downloaded form offline.');
    }
    return this.openCatalogForm(formId);
  }

  /** Renewal must match the capture's version before replacing the cached permission. */
  async openCatalogForm(formId: string, expectedPublicationVersionId?: string): Promise<PublicFormAccessSession> {
    const context = publicRuntimeContextKey(getPublicRuntimeContext(this.configService));
    const apiBaseUrl = this.requireApiBaseUrl();
    const catalogAccessToken = this.configService.getBffConfig()?.serverManagedCatalog ? null : await this.publicCatalogAccessService.getCatalogAccessToken();
    const endpoints = await this.endpointsService.getEndpoints();
    this.assertContext(context);

    const endpoint = this.interpolateFormIdPath(
      `${apiBaseUrl}${endpoints.openPublishedForm}`,
      formId,
    );
    const response = await firstValueFrom(this.http.post<AccessSessionResponse>(
      endpoint,
      {},
      {
        headers: catalogAccessToken ? {Authorization: `Bearer ${catalogAccessToken}`} : undefined,
      },
    ));

    this.assertContext(context);
    const accessSession = response?.accessSession;
    if (!this.isCompleteAccessSession(accessSession, formId)) {
      throw new Error('Public form access session was not returned by catalog open.');
    }
    if (expectedPublicationVersionId && accessSession.publicationVersionId !== expectedPublicationVersionId) {
      throw new Error('The questionnaire changed after this capture was started. The original answer and localId were kept; ask the survey owner to review them instead of sending them under the new version.');
    }

    this.sessionService.setSession(accessSession);
    return accessSession;
  }

  async exchangeSharedLink(formId: string, entryCode: string): Promise<PublicFormAccessSession> {
    const context = publicRuntimeContextKey(getPublicRuntimeContext(this.configService));
    const apiBaseUrl = this.requireApiBaseUrl();
    const endpoints = await this.endpointsService.getEndpoints();
    const endpoint = `${apiBaseUrl}${endpoints.exchangeSharedLinkCode}`;
    const exchangeRequestId = await this.exchangeRequestId(apiBaseUrl, formId, entryCode);
    this.assertContext(context);
    const response = await firstValueFrom(this.http.post<AccessSessionResponse>(endpoint, {
      formId,
      entryCode,
      exchangeRequestId,
      consumerAppId: this.configService.getConsumerAppId() || undefined,
    }));

    this.assertContext(context);
    const accessSession = response?.accessSession;
    if (!this.isCompleteAccessSession(accessSession, formId)) {
      throw new Error('Public form access session was not returned by shared-link exchange.');
    }

    this.sessionService.setSession(accessSession);
    return accessSession;
  }

  /** Save the attempt before HTTP; retries recover one permission, not a second session. */
  private async exchangeRequestId(apiBaseUrl: string, formId: string, entryCode: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(entryCode));
    const codeHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const key = `formly-entry-exchange:${encodeURIComponent(apiBaseUrl)}:${encodeURIComponent(this.configService.getConsumerAppId())}:${encodeURIComponent(formId)}:${codeHash}`;
    const persisted = this.configService.getPublicFormAccessSessionStorageMode() === 'session';
    const existing = this.exchangeAttempts.get(key) ?? (persisted ? sessionStorage.getItem(key) : null);
    if (existing) return existing;
    const id = crypto.randomUUID();
    if (persisted) sessionStorage.setItem(key, id);
    this.exchangeAttempts.set(key, id);
    return id;
  }

  async fetchFormDefinition(formId: string, formReadToken?: string): Promise<PublicFormDefinition> {
    const context = publicRuntimeContextKey(getPublicRuntimeContext(this.configService));
    const apiBaseUrl = this.requireApiBaseUrl();
    const token = `${formReadToken ?? this.sessionService.getSession(formId)?.formReadToken ?? ''}`.trim();
    if (!token) {
      throw new Error(`No form read token available for form ${formId}.`);
    }

    const endpoints = await this.endpointsService.getEndpoints();
    this.assertContext(context);
    const endpoint = this.interpolateFormIdPath(`${apiBaseUrl}${endpoints.getFormDefinition}`, formId);
    const response = await firstValueFrom(this.http.get<PublicFormResponse>(endpoint, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })).catch((error) => {
      if (context === publicRuntimeContextKey(getPublicRuntimeContext(this.configService)) && (error?.status === 401 || error?.status === 403)) this.sessionService.clearSession(formId);
      throw error;
    });

    this.assertContext(context);
    const record = response?.form ?? response?.existingForm ?? response?.document;
    if (!record || this.normalizeId(record._id ?? record.id) !== formId || !Array.isArray(record.fields)) {
      throw new Error(`Public form ${formId} was not returned by the backend.`);
    }

    return {
      formId: this.normalizeId(record._id ?? record.id) || formId,
      publicationVersionId: record.publicationVersionId,
      title: `${record.title ?? record.filename ?? formId}`.trim() || formId,
      description: `${record.description ?? ''}`.trim() || undefined,
      projectId: `${record.projectId ?? ''}`.trim() || undefined,
      formlyFields: this.sanitizeFormlyFields(Array.isArray(record.fields) ? record.fields : []),
    };
  }

  getPublicFormAccessSession(formId: string): PublicFormAccessSession | null {
    return this.sessionService.getSession(formId);
  }

  getRuntimeSession(formId: string): PublicFormAccessSession | null {
    return this.getPublicFormAccessSession(formId);
  }

  clearPublicFormAccessSession(formId: string): void {
    this.sessionService.clearSession(formId);
  }

  clearRuntimeSession(formId: string): void {
    this.clearPublicFormAccessSession(formId);
  }

  private isCompleteAccessSession(
    accessSession: PublicFormAccessSession | null | undefined,
    formId: string,
  ): accessSession is PublicFormAccessSession {
    return accessSession?.formId === formId
      && !!accessSession.formReadToken
      && !!accessSession.responseSubmissionToken
      && accessSession.permissions?.canReadForm === true
      && (accessSession.accessSource === 'catalog' || accessSession.accessSource === 'shared-link')
      && Date.parse(accessSession.formReadExpiresAt) > Date.now()
      && Date.parse(accessSession.responseSubmissionExpiresAt) > Date.now();
  }

  private requireApiBaseUrl(): string {
    const apiBaseUrl = getPublicRuntimeContext(this.configService).apiBaseUrl;
    if (!apiBaseUrl) {
      throw new Error('BFF/forms base URL is not configured.');
    }
    return apiBaseUrl;
  }

  private assertContext(expected: string): void {
    if (expected !== publicRuntimeContextKey(getPublicRuntimeContext(this.configService))) {
      throw new Error('Public runtime context changed during the request. Retry in the current context.');
    }
  }

  private interpolateFormIdPath(pathTemplate: string, formId: string): string {
    return pathTemplate.includes(':id')
      ? pathTemplate.replace(':id', encodeURIComponent(formId))
      : `${pathTemplate.replace(/\/+$/, '')}/${encodeURIComponent(formId)}`;
  }

  private normalizeId(rawId: PublicFormRecord['_id'] | PublicFormRecord['id']): string {
    if (typeof rawId === 'string' || typeof rawId === 'number') {
      return `${rawId}`;
    }
    if (rawId && typeof rawId === 'object' && typeof rawId.$oid === 'string') {
      return rawId.$oid;
    }
    return '';
  }

  private sanitizeFormlyFields(fields: FormlyFieldConfig[]): FormlyFieldConfig[] {
    return fields.map((field) => this.sanitizeFormlyField(field));
  }

  private sanitizeFormlyField(field: FormlyFieldConfig): FormlyFieldConfig {
    const copy: FormlyFieldConfig = { ...(field ?? {}) };
    if (Array.isArray(copy.fieldGroup)) {
      copy.fieldGroup = copy.fieldGroup.map((child) => this.sanitizeFormlyField(child));
    }
    if (copy.fieldArray && typeof copy.fieldArray === 'object') {
      copy.fieldArray = this.sanitizeFormlyField(copy.fieldArray as FormlyFieldConfig);
    }
    return copy;
  }
}
