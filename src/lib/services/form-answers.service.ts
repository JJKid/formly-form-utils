import { Injectable } from '@angular/core';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { BehaviorSubject } from 'rxjs';
import { ConfigService } from './config.service';

export interface FormAnswersSyncState {
  status: 'idle' | 'syncing' | 'paused' | 'error';
  lastEventAt: string | null;
  message?: string;
}

interface PouchDBPutResult {
  ok: boolean;
  id: string;
  rev: string;
}

interface StoredPublicFormAnswers {
  _id: string;
  formFilename: string;
  formAnswers: unknown;
}

@Injectable({
  providedIn: 'root',
})
export class FormAnswersService {
  private localPouchDB: any | null = null;
  private remoteCouchDB: string | null = null;
  private pouchDBConfig: { localAnswersDb: string; remote: string } | null = null;
  private initPromise: Promise<void> | null = null;
  private readonly syncStateSubject = new BehaviorSubject<FormAnswersSyncState>({
    status: 'idle',
    lastEventAt: null,
  });

  readonly syncState$ = this.syncStateSubject.asObservable();

  constructor(private readonly configService: ConfigService) {
    const pouchDBConfig = this.configService.getPouchDBConfig();
    if (!pouchDBConfig) {
      console.error('PouchDB/CouchDB configuration not found.');
      return;
    }

    this.pouchDBConfig = {
      localAnswersDb: pouchDBConfig.localAnswersDb,
      remote: pouchDBConfig.remote,
    };
  }

  async addPublicFormAnswers(formFilename: string, formAnswers: unknown): Promise<string> {
    return this.persistPublicFormAnswers(formFilename, formAnswers);
  }

  async addPublicFormAnswersFromFormly(
    formFilename: string,
    payload: unknown,
    fields: FormlyFieldConfig[] = [],
  ): Promise<string> {
    const normalizedPayload = this.normalizeFormlyPayload(payload, fields);
    return this.persistPublicFormAnswers(formFilename, normalizedPayload);
  }

  private async persistPublicFormAnswers(formFilename: string, formAnswers: unknown): Promise<string> {
    try {
      const localPouchDB = await this.getLocalPouchDB();
      const document: StoredPublicFormAnswers = {
        _id: `formAnswers:${Date.now()}`,
        formFilename,
        formAnswers,
      };
      let result: PouchDBPutResult;
      try {
        result = await localPouchDB.put(document);
      } catch (error) {
        if ((error as { status?: number } | null)?.status !== 409) {
          throw error;
        }
        const suffix = Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)),
          (value) => value.toString(16).padStart(8, '0')).join('');
        result = await localPouchDB.put({ ...document, _id: `${document._id}:${suffix}` });
      }
      return `Saved form answers: ${result.id} Revision: ${result.rev}`;
    } catch (error) {
      console.error('Error saving form answers:', error);
      throw new Error('Failed to save form answers');
    }
  }

  private async ensurePouchDB(): Promise<void> {
    if (this.localPouchDB) {
      return;
    }
    if (!this.pouchDBConfig) {
      throw new Error('PouchDB/CouchDB configuration not found.');
    }

    if (!this.initPromise) {
      this.initPromise = (async () => {
        const module = await import('pouchdb');
        const PouchDBConstructor = (module as any).default ?? module;
        this.localPouchDB = new PouchDBConstructor(this.pouchDBConfig!.localAnswersDb);
        this.remoteCouchDB = this.pouchDBConfig!.remote;

        if (this.remoteCouchDB?.trim()) {
          this.setupPushReplication();
        }
      })();
    }

    await this.initPromise;
  }

  private async getLocalPouchDB(): Promise<any> {
    await this.ensurePouchDB();
    if (!this.localPouchDB) {
      throw new Error('PouchDB not initialized.');
    }
    return this.localPouchDB;
  }

  private setupPushReplication(): void {
    if (!this.localPouchDB || !this.remoteCouchDB?.trim()) {
      return;
    }

    this.syncStateSubject.next({
      status: 'syncing',
      lastEventAt: new Date().toISOString(),
      message: 'Starting push replication.',
    });

    this.localPouchDB.replicate.to(this.remoteCouchDB, { live: true, retry: true })
      .on('paused', (err: unknown) => {
        this.syncStateSubject.next({
          status: err ? 'error' : 'paused',
          lastEventAt: new Date().toISOString(),
          message: err ? 'Push paused due to error.' : 'Push idle.',
        });
      })
      .on('active', () => {
        this.syncStateSubject.next({
          status: 'syncing',
          lastEventAt: new Date().toISOString(),
          message: 'Push active.',
        });
      })
      .on('denied', () => {
        this.syncStateSubject.next({
          status: 'error',
          lastEventAt: new Date().toISOString(),
          message: 'Push denied.',
        });
      })
      .on('complete', () => {
        this.syncStateSubject.next({
          status: 'paused',
          lastEventAt: new Date().toISOString(),
          message: 'Push complete.',
        });
      })
      .on('error', () => {
        this.syncStateSubject.next({
          status: 'error',
          lastEventAt: new Date().toISOString(),
          message: 'Push error.',
        });
      });
  }

  private normalizeFormlyPayload(
    payload: unknown,
    fields: FormlyFieldConfig[],
  ): Record<string, unknown> {
    const normalized = this.asRecord(payload);
    const prefixes = this.collectNoAnswerPrefixes(fields);

    Object.entries(normalized).forEach(([key, value]) => {
      if (value !== '') {
        return;
      }
      if (this.shouldSkipNoAnswerNormalizationKey(key)) {
        return;
      }
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        normalized[key] = 'N';
      }
    });

    return normalized;
  }

  private collectNoAnswerPrefixes(fields: FormlyFieldConfig[]): string[] {
    const prefixes: string[] = [];

    const walk = (fieldList: FormlyFieldConfig[]): void => {
      (fieldList ?? []).forEach((field) => {
        const type = `${field?.type ?? ''}`.trim().toLowerCase();
        const key = this.resolveFieldKey(field);
        if (key) {
          const isMatrixMultiple =
            type === 'matrix'
            && `${field?.props?.['matrix']?.['selectionMode'] ?? field?.props?.['selectionMode'] ?? ''}`.trim().toLowerCase() === 'multiple';
          const isMultiChoice =
            type === 'checkboxwithtext'
            || type === 'multicheckbox'
            || ((type === 'selectinline' || type === 'select') && !!field?.props?.['multiple']);
          if (isMatrixMultiple || isMultiChoice) {
            prefixes.push(`${key}_`);
          }
        }

        if (Array.isArray(field?.fieldGroup) && field.fieldGroup.length > 0) {
          walk(field.fieldGroup);
        }
      });
    };

    walk(fields ?? []);
    return prefixes;
  }

  private resolveFieldKey(field: FormlyFieldConfig): string {
    if (typeof field?.key === 'string') {
      return field.key.trim();
    }
    if (typeof field?.key === 'number') {
      return `${field.key}`;
    }
    return '';
  }

  private asRecord(payload: unknown): Record<string, unknown> {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      return { ...(payload as Record<string, unknown>) };
    }
    return {};
  }

  private shouldSkipNoAnswerNormalizationKey(key: string): boolean {
    const normalizedKey = `${key ?? ''}`.toLowerCase();
    return normalizedKey.endsWith('_value')
      || normalizedKey.endsWith('_comment')
      || normalizedKey.endsWith('__othercomment')
      || normalizedKey.endsWith('__comments');
  }
}
