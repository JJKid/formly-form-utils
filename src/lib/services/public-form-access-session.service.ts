import { Injectable } from '@angular/core';
import { PublicFormAccessSession } from '../interfaces/public-form-access.interface';
import { ConfigService } from './config.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { getPublicRuntimeContext, publicRuntimeContextKey } from './public-runtime-context';

const SESSION_STORAGE_PREFIX = 'formly-runtime-access:';

@Injectable({
  providedIn: 'root',
})
export class PublicFormAccessSessionService {
  private readonly sessionMap = new Map<string, PublicFormAccessSession>();
  private memoryContext = '';

  constructor(
    private readonly configService: ConfigService,
    private readonly logger: FormlyRuntimeLoggerService,
  ) {}

  setSession(session: PublicFormAccessSession): void {
    if (!session?.formId || !session?.formReadToken || !session?.responseSubmissionToken || this.isExpired(session)) {
      return;
    }

    this.sessionMap.set(this.getStorageKey(session.formId), session);
    if (this.configService.getPublicFormAccessSessionStorageMode() !== 'session' || typeof sessionStorage === 'undefined') {
      return;
    }

    try {
      sessionStorage.setItem(this.getStorageKey(session.formId), JSON.stringify(session));
    } catch (error) {
      this.logger.warn('Could not persist public form access session.', { formId: session.formId, error }, 'PublicFormAccessSession');
    }
  }

  getSession(formId: string): PublicFormAccessSession | null {
    const normalizedFormId = `${formId ?? ''}`.trim();
    if (!normalizedFormId) {
      return null;
    }

    const inMemory = this.sessionMap.get(this.getStorageKey(normalizedFormId)) ?? null;
    if (inMemory && !this.isExpired(inMemory)) {
      return inMemory;
    }

    if (this.configService.getPublicFormAccessSessionStorageMode() !== 'session' || typeof sessionStorage === 'undefined') {
      if (inMemory && this.isExpired(inMemory)) {
        this.clearSession(normalizedFormId);
      }
      return null;
    }

    try {
      const stored = sessionStorage.getItem(this.getStorageKey(normalizedFormId));
      if (!stored) {
        return null;
      }

      const parsed = JSON.parse(stored) as PublicFormAccessSession;
      if (parsed?.formId !== normalizedFormId || this.isExpired(parsed)) {
        this.clearSession(normalizedFormId);
        return null;
      }

      this.sessionMap.set(this.getStorageKey(normalizedFormId), parsed);
      return parsed;
    } catch (error) {
      this.logger.warn('Could not read public form access session.', { formId: normalizedFormId, error }, 'PublicFormAccessSession');
      return null;
    }
  }

  clearSession(formId: string): void {
    const normalizedFormId = `${formId ?? ''}`.trim();
    if (!normalizedFormId) {
      return;
    }

    this.sessionMap.delete(this.getStorageKey(normalizedFormId));
    if (typeof sessionStorage === 'undefined') {
      return;
    }

    try {
      sessionStorage.removeItem(this.getStorageKey(normalizedFormId));
    } catch {}
  }

  private getStorageKey(formId: string): string {
    const context = publicRuntimeContextKey(getPublicRuntimeContext(this.configService));
    if (this.memoryContext !== context) {
      this.sessionMap.clear();
      this.memoryContext = context;
    }
    return `${SESSION_STORAGE_PREFIX}${context}:${encodeURIComponent(formId)}`;
  }

  private isExpired(session: PublicFormAccessSession | null | undefined): boolean {
    if (!session?.formId || !session.formReadToken || !session.responseSubmissionToken
      || !session.permissions || typeof session.permissions.canReadForm !== 'boolean'
      || typeof session.permissions.canSubmitAnswers !== 'boolean'
      || !session.responsePolicy || typeof session.responsePolicy.allowMultipleResponses !== 'boolean'
      || (session.accessSource !== 'catalog' && session.accessSource !== 'shared-link')) {
      return true;
    }
    const expiry = Date.parse(session.responseSubmissionExpiresAt);
    return !Number.isFinite(expiry) || expiry <= Date.now();
  }
}
