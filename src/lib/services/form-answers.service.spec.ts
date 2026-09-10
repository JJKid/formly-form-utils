import { BehaviorSubject } from 'rxjs';
import { ConfigService } from './config.service';
import { FormAnswersService, FormAnswersSyncState } from './form-answers.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { PublicFormAccessService } from './public-form-access.service';

class MemoryPouchDB {
  private readonly docs = new Map<string, any>();
  private readonly revisions = new Map<string, number>();

  async put(doc: any): Promise<{ ok: boolean; id: string; rev: string }> {
    const id = doc._id;
    const revision = (this.revisions.get(id) ?? 0) + 1;
    const rev = `${revision}-mock`;
    this.revisions.set(id, revision);
    this.docs.set(id, { ...doc, _rev: rev });
    return { ok: true, id, rev };
  }

  async get(id: string): Promise<any> {
    const doc = this.docs.get(id);
    if (!doc) {
      throw { status: 404 };
    }
    return { ...doc };
  }

  async allDocs(): Promise<{ rows: Array<{ doc: any }> }> {
    return {
      rows: Array.from(this.docs.values()).map((doc) => ({ doc: { ...doc } })),
    };
  }

  dump(): any[] {
    return Array.from(this.docs.values()).map((doc) => ({ ...doc }));
  }
}

describe('FormAnswersService', () => {
  let fetchSpy: jasmine.Spy;

  afterEach(() => {
    fetchSpy?.and.callThrough();
  });

  function createService(options?: {
    apiBaseUrl?: string | null;
    pouchDB?: MemoryPouchDB;
  }): {
    service: FormAnswersService;
    pouchDB: MemoryPouchDB;
    publicFormAccess: jasmine.SpyObj<PublicFormAccessService>;
  } {
    const pouchDB = options?.pouchDB ?? new MemoryPouchDB();
    const configService = {
      getApiBaseUrl: () => options?.apiBaseUrl === undefined ? 'https://bff.test' : options.apiBaseUrl,
      getAuthAdapter: () => null,
      getPouchDBConfig: () => ({
        localAnswersStoreName: 'answers-test',
        localFormsCatalogStoreName: 'catalog-test',
      }),
    } as Pick<ConfigService, 'getApiBaseUrl' | 'getAuthAdapter' | 'getPouchDBConfig'>;

    const logger = jasmine.createSpyObj<FormlyRuntimeLoggerService>('FormlyRuntimeLoggerService', [
      'error',
      'warn',
      'info',
      'debug',
    ]);
    const endpointsService = {
      getEndpoints: async () => ({
        renewCatalogAccess: '/public/apps/:consumerAppId/catalog/renew',
        listPublishedForms: '/public/catalog/forms',
        openPublishedForm: '/public/forms/:id/open',
        exchangeSharedLinkCode: '/public/forms/access/exchange',
        getFormDefinition: '/public/forms/:id',
        submitFormAnswers: '/public/forms/answers',
      }),
    } as Pick<PublicRuntimeEndpointsService, 'getEndpoints'>;

    const service = Object.create(FormAnswersService.prototype) as FormAnswersService;
    (service as any).configService = configService;
    (service as any).endpointsService = endpointsService;
    (service as any).logger = logger;
    const publicFormAccess = jasmine.createSpyObj<PublicFormAccessService>('PublicFormAccessService', [
      'openCatalogForm',
    ]);
    (service as any).publicFormAccess = publicFormAccess;
    (service as any).localPouchDB = pouchDB;
    (service as any).initPromise = null;
    (service as any).flushPromise = null;
    (service as any).syncStateSubject = new BehaviorSubject<FormAnswersSyncState>({
      status: 'idle',
      lastEventAt: null,
      online: true,
      message: 'Waiting for answer sync activity.',
    });
    (service as any).isBrowserOnline = () => true;
    return { service, pouchDB, publicFormAccess };
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('stores public answers locally before syncing and transitions pending answers to synced', async () => {
    const { service, pouchDB } = createService();
    let postedBody: any;
    fetchSpy = spyOn(window as any, 'fetch').and.callFake(async (_url: string, init: RequestInit) => {
      postedBody = JSON.parse(`${init.body}`);
      return jsonResponse({
        storedCount: 1,
        items: [{ localId: postedBody.answers[0].localId, storedId: 'couch-answer-1' }],
      });
    });

    const result = await service.addPublicFormAnswersFromFormly(
      'form-123',
      { name: 'Ana' },
      [],
      {
        responseSubmissionToken: 'response-submission-token',
        responseSubmissionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        accessSource: 'catalog',
      },
    );

    const [storedDoc] = pouchDB.dump();
    expect(result.delivery).toBe('synced');
    expect(result.message).toContain('synced with the BFF');
    expect(storedDoc.type).toBe('public-form-answer');
    expect(storedDoc.formId).toBe('form-123');
    expect(storedDoc.formAnswers).toEqual({ name: 'Ana' });
    expect(storedDoc.responseSubmissionToken).toBe('response-submission-token');
    expect(storedDoc.syncStatus).toBe('synced');
    expect(storedDoc.storedId).toBe('couch-answer-1');
    expect(postedBody.answers[0]).toEqual(jasmine.objectContaining({
      localId: storedDoc._id,
      formId: 'form-123',
      formFilename: 'form-123',
      formAnswers: { name: 'Ana' },
    }));
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://bff.test/public/forms/answers',
      jasmine.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
  });

  it('keeps answers local when no backend base URL is configured', async () => {
    const { service, pouchDB } = createService({ apiBaseUrl: null });
    fetchSpy = spyOn(window as any, 'fetch');

    const result = await service.addPublicFormAnswers(
      'survey-a',
      { age: 42 },
      {
        responseSubmissionToken: 'response-submission-token',
        responseSubmissionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        accessSource: 'catalog',
      },
    );

    const [storedDoc] = pouchDB.dump();
    expect(result.delivery).toBe('stored-local');
    expect(storedDoc.syncStatus).toBe('pending');
    expect(result.syncState.status).toBe('paused');
    expect(result.syncState.message).toBe('No BFF configured. Answers stay local.');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('marks pending answers as error when the backend rejects sync', async () => {
    const { service, pouchDB } = createService();
    fetchSpy = spyOn(window as any, 'fetch').and.resolveTo(
      new Response('validation failed', { status: 422, statusText: 'Unprocessable Entity' }),
    );

    const result = await service.addPublicFormAnswers(
      'survey-a',
      { answer: 'bad' },
      {
        responseSubmissionToken: 'response-submission-token',
        responseSubmissionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        accessSource: 'catalog',
      },
    );

    const [storedDoc] = pouchDB.dump();
    expect(result.delivery).toBe('sync-error');
    expect(storedDoc.syncStatus).toBe('error');
    expect(storedDoc.lastError).toBe('BFF answer sync failed: validation failed');
    expect(result.syncState.status).toBe('error');
    expect(result.syncState.message).toBe('BFF answer sync failed: validation failed');
  });

  it('renews an expired catalog submission permission before syncing', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    publicFormAccess.openCatalogForm.and.resolveTo({
      formId: 'form-123',
      accessSource: 'catalog',
      formReadToken: 'new-read-token',
      formReadExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      responseSubmissionToken: 'new-response-token',
      responseSubmissionExpiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      permissions: { canReadForm: true, canSubmitAnswers: true },
      responsePolicy: { allowMultipleResponses: false, maxResponsesAllowed: 1 },
    });
    fetchSpy = spyOn(window as any, 'fetch').and.callFake(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(`${init.body}`);
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer new-response-token');
      return jsonResponse({
        storedCount: 1,
        items: [{ localId: body.answers[0].localId, storedId: 'stored-renewed' }],
      });
    });

    const result = await service.addPublicFormAnswersFromFormly(
      'form-123',
      { name: 'Ana' },
      [],
      {
        responseSubmissionToken: 'expired-response-token',
        responseSubmissionExpiresAt: new Date(Date.now() - 1000).toISOString(),
        accessSource: 'catalog',
      },
    );

    expect(result.delivery).toBe('synced');
    expect(publicFormAccess.openCatalogForm).toHaveBeenCalledOnceWith('form-123');
    expect(pouchDB.dump()[0].responseSubmissionToken).toBe('new-response-token');
  });

  it('does not silently renew an expired shared-link permission', async () => {
    const { service, publicFormAccess } = createService();
    fetchSpy = spyOn(window as any, 'fetch');

    const result = await service.addPublicFormAnswersFromFormly(
      'form-123',
      { name: 'Ana' },
      [],
      {
        responseSubmissionToken: 'expired-response-token',
        responseSubmissionExpiresAt: new Date(Date.now() - 1000).toISOString(),
        accessSource: 'shared-link',
      },
    );

    expect(result.delivery).toBe('sync-error');
    expect(result.message).toContain('Open the shared link again');
    expect(publicFormAccess.openCatalogForm).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
