import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { firstValueFrom } from 'rxjs';
import { PublicFormAccessSession, PublicFormDefinition } from '../interfaces/public-form-access.interface';
import { ConfigService } from './config.service';
import { PublicCatalogAccessService } from './public-catalog-access.service';
import { PublicFormAccessSessionService } from './public-form-access-session.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';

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
  constructor(
    private readonly http: HttpClient,
    private readonly configService: ConfigService,
    private readonly publicCatalogAccessService: PublicCatalogAccessService,
    private readonly sessionService: PublicFormAccessSessionService,
    private readonly endpointsService: PublicRuntimeEndpointsService,
  ) {}

  async openCatalogForm(formId: string): Promise<PublicFormAccessSession> {
    const apiBaseUrl = this.requireApiBaseUrl();
    const catalogAccessToken = await this.publicCatalogAccessService.getCatalogAccessToken();
    const endpoints = await this.endpointsService.getEndpoints();

    const endpoint = this.interpolateFormIdPath(
      `${apiBaseUrl}${endpoints.openPublishedForm}`,
      formId,
    );
    const response = await firstValueFrom(this.http.post<AccessSessionResponse>(
      endpoint,
      {},
      {
        headers: {
          Authorization: `Bearer ${catalogAccessToken}`,
        },
      },
    ));

    const accessSession = response?.accessSession;
    if (!this.isCompleteAccessSession(accessSession)) {
      throw new Error('Public form access session was not returned by catalog open.');
    }

    this.sessionService.setSession(accessSession);
    return accessSession;
  }

  async exchangeSharedLink(formId: string, entryCode: string): Promise<PublicFormAccessSession> {
    const apiBaseUrl = this.requireApiBaseUrl();
    const endpoints = await this.endpointsService.getEndpoints();
    const endpoint = `${apiBaseUrl}${endpoints.exchangeSharedLinkCode}`;
    const response = await firstValueFrom(this.http.post<AccessSessionResponse>(endpoint, {
      formId,
      entryCode,
      consumerAppId: this.configService.getConsumerAppId() || undefined,
    }));

    const accessSession = response?.accessSession;
    if (!this.isCompleteAccessSession(accessSession)) {
      throw new Error('Public form access session was not returned by shared-link exchange.');
    }

    this.sessionService.setSession(accessSession);
    return accessSession;
  }

  async fetchFormDefinition(formId: string, formReadToken?: string): Promise<PublicFormDefinition> {
    const apiBaseUrl = this.requireApiBaseUrl();
    const token = `${formReadToken ?? this.sessionService.getSession(formId)?.formReadToken ?? ''}`.trim();
    if (!token) {
      throw new Error(`No form read token available for form ${formId}.`);
    }

    const endpoints = await this.endpointsService.getEndpoints();
    const endpoint = this.interpolateFormIdPath(`${apiBaseUrl}${endpoints.getFormDefinition}`, formId);
    const response = await firstValueFrom(this.http.get<PublicFormResponse>(endpoint, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }));

    const record = response?.form ?? response?.existingForm ?? response?.document;
    if (!record) {
      throw new Error(`Public form ${formId} was not returned by the backend.`);
    }

    return {
      formId: this.normalizeId(record._id ?? record.id) || formId,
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
  ): accessSession is PublicFormAccessSession {
    return !!accessSession?.formReadToken && !!accessSession?.responseSubmissionToken;
  }

  private requireApiBaseUrl(): string {
    const apiBaseUrl = this.configService.getApiBaseUrl();
    if (!apiBaseUrl) {
      throw new Error('BFF/forms base URL is not configured.');
    }
    return apiBaseUrl;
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
