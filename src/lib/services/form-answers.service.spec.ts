import { BehaviorSubject } from 'rxjs';
import type PouchDB from 'pouchdb';
import { ConfigService } from './config.service';
import { FormAnswersService, FormAnswersSyncState } from './form-answers.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { PublicFormAccessService } from './public-form-access.service';

import { publicRuntimeContextKey } from './public-runtime-context';

class MemoryPouchDB {
  async list(){return this.dump();}
  async close(){}
  private readonly docs = new Map<string, any>();
  private readonly revisions = new Map<string, number>();

  async put(doc: any): Promise<{ ok: boolean; id: string; rev: string }> {
    const id = doc._id;
    const previous = this.docs.get(id);
    if (previous && previous._rev !== doc._rev) throw { status: 409 };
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

  async compact(): Promise<{ ok: true }> { return { ok: true }; }
}

describe('FormAnswersService', () => {
  let fetchSpy: jasmine.Spy;

  afterEach(() => {
    fetchSpy?.and.callThrough();
  });

  it('keeps the timeout active while reading a stalled response body', async () => {
    const { service } = createService();
    let startedBody!: () => void;
    const bodyStarted = new Promise<void>(resolve => { startedBody = resolve; });
    fetchSpy = spyOn(globalThis, 'fetch').and.callFake(async (_url: RequestInfo | URL, options?: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('Response body timeout')));
        startedBody();
      }),
    } as Response));
    jasmine.clock().install();
    try {
      const request = (service as any).fetchJsonWithAuth('https://bff.test', { method: 'POST' });
      const expectation = expectAsync(request).toBeRejectedWithError('Response body timeout');
      await bodyStarted;
      jasmine.clock().tick(30000);
      await expectation;
      expect((service as any).requests.size).toBe(0);
    } finally { jasmine.clock().uninstall(); }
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
      getConsumerAppId: () => 'test-consumer',
      getPouchDBConfig: () => ({
        localAnswersStoreName: 'answers-test',
        localFormsCatalogStoreName: 'catalog-test',
      }),
    } as Pick<ConfigService, 'getApiBaseUrl' | 'getAuthAdapter' | 'getPouchDBConfig' | 'getConsumerAppId'>;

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
      'getPublicFormAccessSession',
    ]);
    (service as any).publicFormAccess = publicFormAccess;
    (service as any).localPouchDB = pouchDB;
    (service as any).initPromise = null;
    (service as any).flushPromise = null;
    (service as any).requests = new Set<AbortController>();
    (service as any).destroyed = false;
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

  async function seed(pouchDB: MemoryPouchDB, id: string, token = 'token'): Promise<void> {
    await pouchDB.put({ _id: id, type: 'public-form-answer', formId: 'form-123', formFilename: 'form-123',
      destination: { apiBaseUrl: 'https://bff.test', consumerAppId: 'test-consumer' },
      formAnswers: { Q01: '' }, submittedAt: new Date().toISOString(), accessSource: 'catalog', syncStatus: 'pending',
      responseSubmissionToken: token, responseSubmissionExpiresAt: new Date(Date.now() + 60000).toISOString() });
  }

  it('marks only explicitly acknowledged localIds as synced and retries the remainder', async () => {
    const { service, pouchDB } = createService();
    await seed(pouchDB, 'first'); await seed(pouchDB, 'second');
    fetchSpy = spyOn(window, 'fetch').and.resolveTo(jsonResponse({ items: [{ localId: 'first', storedId: 'stored-first' }] }));
    await service.flushPendingAnswers();
    expect((await pouchDB.get('first')).syncStatus).toBe('synced');
    expect((await pouchDB.get('second')).syncStatus).toBe('error');
    fetchSpy.and.callFake(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.answers.map((answer: any) => answer.localId)).toEqual(['second']);
      return jsonResponse({ items: [{ localId: 'second', storedId: 'stored-second' }] });
    });
    await service.flushPendingAnswers();
    expect((await pouchDB.get('first')).storedId).toBe('stored-first');
    expect((await pouchDB.get('second')).syncStatus).toBe('synced');
  });

  it('returns the existing local capture receipt if synchronization throws after the write', async () => {
    const { service, pouchDB } = createService({ apiBaseUrl: null });
    spyOn(service, 'flushPendingAnswers').and.rejectWith(new Error('Temporary storage failure'));
    const result = await service.addPublicFormAnswersFromFormly('form-123', { Q01: 'A1' });
    expect(result.delivery).toBe('sync-error');
    expect(result.localId).toBe(pouchDB.dump()[0]._id);
    expect(pouchDB.dump().length).toBe(1);
  });

  it('does not report an uncommitted capture when rereading its delivery status fails', async () => {
    const { service, pouchDB } = createService({ apiBaseUrl: null });
    spyOn(pouchDB, 'get').and.rejectWith(new Error('Connection closed'));
    const result = await service.addPublicFormAnswersFromFormly('form-123', { Q01: 'A1' });
    expect(result.delivery).toBe('sync-error');
    expect(result.localId).toBe(pouchDB.dump()[0]._id);
    expect(result.message).toContain('stored locally');
  });

  it('does not revert successful groups when a later group fails', async () => {
    const { service, pouchDB } = createService();
    await seed(pouchDB, 'first', 'token-one'); await seed(pouchDB, 'second', 'token-two');
    fetchSpy = spyOn(window, 'fetch').and.callFake(async (_url, init) => {
      const id = JSON.parse(String(init?.body)).answers[0].localId;
      return id === 'first' ? jsonResponse({ items: [{ localId: id, storedId: 'stored-first' }] }) : jsonResponse({}, 503);
    });
    await service.flushPendingAnswers();
    expect((await pouchDB.get('first')).syncStatus).toBe('synced');
    expect((await pouchDB.get('second')).syncStatus).toBe('error');
  });

  it('keeps uncertain submissions after expiry without obtaining another permission or sending twice', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    await seed(pouchDB, 'uncertain');
    fetchSpy = spyOn(window, 'fetch').and.rejectWith(new Error('Connection lost after upload'));
    await service.flushPendingAnswers();
    const pending = await pouchDB.get('uncertain');
    expect(pending.lastSubmissionAttemptAt).toBeTruthy();
    await pouchDB.put({ ...pending, responseSubmissionExpiresAt: new Date(Date.now() - 1000).toISOString() });
    await service.flushPendingAnswers();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(publicFormAccess.openCatalogForm).not.toHaveBeenCalled();
    expect((await pouchDB.get('uncertain')).lastError).toContain('verify receipt');
  });

  it('splits a pending queue into requests within the backend limit', async () => {
    const { service, pouchDB } = createService();
    for (let index = 0; index < 101; index++) await seed(pouchDB, `answer-${index}`);
    const sizes: number[] = [];
    fetchSpy = spyOn(window, 'fetch').and.callFake(async (_url, init) => {
      const answers = JSON.parse(String(init?.body)).answers;
      sizes.push(answers.length);
      return jsonResponse({ items: answers.map((answer: any) => ({ localId: answer.localId, storedId: `stored-${answer.localId}` })) });
    });
    await service.flushPendingAnswers();
    expect(sizes).toEqual([100, 1]);
    expect(pouchDB.dump().filter(doc => doc.syncStatus === 'synced').length).toBe(101);
  });

  it('preserves missing, explicit negative and text answers without guessing LimeSurvey codes', async () => {
    const { service, pouchDB } = createService({ apiBaseUrl: null });
    const payload = { Q01_A1: '', Q01_A2: false, Q01_A3: 'N', Q01_comment: 'Text', Q02: 0 };
    await service.addPublicFormAnswersFromFormly('form-123', payload, [
      { key: 'Q01', type: 'selectInline', props: { multiple: true } },
    ]);
    expect(pouchDB.dump()[0].formAnswers).toEqual(payload);
  });

  it('rejects malformed response models instead of silently storing an empty capture', async () => {
    const { service, pouchDB } = createService({ apiBaseUrl: null });
    for (const payload of [null, undefined, false, 0, 'answer', ['A1']]) {
      await expectAsync(service.addPublicFormAnswersFromFormly('form-123', payload))
        .toBeRejectedWithError('Form answers must be an object containing response keys and values.');
    }
    expect(pouchDB.dump()).toEqual([]);
  });

  it('retries real PouchDB initialization after a constructor failure', async () => {
    const { service } = createService({ apiBaseUrl: null });
    const storage = service as unknown as {
      localPouchDB: PouchDB.Database | null;
      configService: { getPouchDBConfig(): { localAnswersStoreName: unknown } };
      getLocalPouchDB(): Promise<PouchDB.Database>;
    };
    storage.localPouchDB = null;
    let databaseName: unknown = 123;
    storage.configService.getPouchDBConfig = () => ({ localAnswersStoreName: databaseName });
    await expectAsync(storage.getLocalPouchDB()).toBeRejected();
    databaseName = `answers-test-${crypto.randomUUID()}`;
    const realDatabase = await storage.getLocalPouchDB();
    try {
      const payload = { Q01: false, Q02: 0, Q03: '', Q04: { row: 'A1' } };
      const result = await service.addPublicFormAnswersFromFormly('form-example', payload);
      expect((await realDatabase.get<{ formAnswers: unknown }>(result.localId)).formAnswers).toEqual(payload);
      expect(result.delivery).toBe('stored-local');
     } finally {
      await realDatabase.close();
      const {default:Database}=await import('pouchdb');
      await new Database(String(databaseName)+':'+publicRuntimeContextKey({apiBaseUrl:'',consumerAppId:'test-consumer'})).destroy();
    }
  });

  it('removes exactly its connectivity listeners when destroyed', async () => {
    spyOn(FormAnswersService.prototype as any, 'ensurePouchDB').and.resolveTo();
    const add = spyOn(window, 'addEventListener').and.callThrough();
    const remove = spyOn(window, 'removeEventListener').and.callThrough();
    const logger = jasmine.createSpyObj('logger', ['error', 'debug']);
    const service = new FormAnswersService({} as any, {} as any, logger, {} as any);
    service.ngOnDestroy();
    for (const event of ['online', 'offline']) {
      const registration = add.calls.allArgs().find(args => args[0] === event)!;
      expect(remove).toHaveBeenCalledWith(event, registration[1]);
    }
    await Promise.resolve();
  });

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
    expect(storedDoc.responseSubmissionToken).toBeUndefined();
    expect(storedDoc._id).toMatch(/^formAnswers:[0-9a-f]{64}$/);
    expect(result.localRevision).toBe(storedDoc._rev);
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

  it('renews an expired catalog submission permission only for the same publication version', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    publicFormAccess.openCatalogForm.and.resolveTo({
      formId: 'form-123',
      publicationVersionId: 'version-one',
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
        publicationVersionId: 'version-one',
        responseSubmissionExpiresAt: new Date(Date.now() - 1000).toISOString(),
        accessSource: 'catalog',
      },
    );

    expect(result.delivery).toBe('synced');
    expect(publicFormAccess.openCatalogForm).toHaveBeenCalledOnceWith('form-123', 'version-one');
    expect(pouchDB.dump()[0].responseSubmissionToken).toBeUndefined();
    const reloaded = createService({ pouchDB });
    expect((await reloaded.service.getPublicCapture('form-123', 'new-response-token'))?.localId).toBe(result.localId);
    const duplicate = await reloaded.service.addPublicFormAnswersFromFormly('form-123', { name: 'Second copy' }, [], { responseSubmissionToken: 'new-response-token' });
    expect(duplicate.localId).toBe(result.localId);
    expect(pouchDB.dump().length).toBe(1);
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

  it('stores the version from the matching permission, never from another open capture', async () => {
    const { service, pouchDB, publicFormAccess } = createService({ apiBaseUrl: null });
    publicFormAccess.getPublicFormAccessSession.and.returnValue({
      formId: 'form-123', publicationVersionId: 'version-one', responseSubmissionToken: 'token-one',
    } as any);
    await service.addPublicFormAnswersFromFormly('form-123', { Q01: 0 }, [], { responseSubmissionToken: 'token-one' });
    await service.addPublicFormAnswersFromFormly('form-123', { Q01: false }, [], { responseSubmissionToken: 'token-two' });
    expect(pouchDB.dump().find(doc => doc.responseSubmissionToken === 'token-one').publicationVersionId).toBe('version-one');
    expect(pouchDB.dump().find(doc => doc.responseSubmissionToken === 'token-two').publicationVersionId).toBeUndefined();
  });

  it('keeps an expired capture locally when its original version is unknown', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    fetchSpy = spyOn(window, 'fetch');
    const result = await service.addPublicFormAnswersFromFormly('form-123', { Q01: 'Original answer' }, [], {
      responseSubmissionToken: 'old-token', responseSubmissionExpiresAt: '2000-01-01T00:00:00Z', accessSource: 'catalog',
    });
    expect(result.delivery).toBe('sync-error');
    expect(result.message).toContain('original publication version is unknown');
    expect(publicFormAccess.openCatalogForm).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pouchDB.dump()[0]).toEqual(jasmine.objectContaining({ _id: result.localId,
      formAnswers: { Q01: 'Original answer' }, responseSubmissionToken: 'old-token' }));
  });

  it('does not submit an expired V1 capture under a newly opened V2 permission', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    publicFormAccess.openCatalogForm.and.rejectWith(new Error('The questionnaire changed after this capture was started.'));
    fetchSpy = spyOn(window, 'fetch');
    const result = await service.addPublicFormAnswersFromFormly('form-123', { Q01: 0 }, [], {
      publicationVersionId: 'version-one', responseSubmissionToken: 'old-token',
      responseSubmissionExpiresAt: '2000-01-01T00:00:00Z', accessSource: 'catalog',
    });
    expect(result.delivery).toBe('sync-error');
    expect(result.message).toContain('questionnaire changed');
    expect(publicFormAccess.openCatalogForm).toHaveBeenCalledOnceWith('form-123', 'version-one');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pouchDB.dump()[0]).toEqual(jasmine.objectContaining({ _id: result.localId,
      publicationVersionId: 'version-one', formAnswers: { Q01: 0 }, responseSubmissionToken: 'old-token' }));
  });

  it('keeps the body and localId after a version conflict and does not renew or duplicate it', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    fetchSpy = spyOn(window, 'fetch').and.resolveTo(jsonResponse({ code: 'PUBLICATION_VERSION_REQUIRED',
      message: 'Keep the pending capture; its original publication version is unknown.' }, 409));
    const result = await service.addPublicFormAnswersFromFormly('form-123', { Q01: 'N' }, [], {
      responseSubmissionToken: 'old-token', responseSubmissionExpiresAt: '2099-01-01T00:00:00Z', accessSource: 'catalog',
    });
    expect(result.delivery).toBe('sync-error');
    const before = pouchDB.dump()[0];
    expect(before).toEqual(jasmine.objectContaining({ _id: result.localId, formAnswers: { Q01: 'N' }, responseSubmissionToken: 'old-token' }));
    expect(before.lastSubmissionAttemptAt).toBeDefined();
    await pouchDB.put({ ...before, responseSubmissionExpiresAt: '2000-01-01T00:00:00Z' });
    await service.flushPendingAnswers();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(publicFormAccess.openCatalogForm).not.toHaveBeenCalled();
    expect(pouchDB.dump()).toHaveSize(1);
    expect(pouchDB.dump()[0]._id).toBe(result.localId);
    expect(pouchDB.dump()[0].formAnswers).toEqual({ Q01: 'N' });
  });

  it('keeps missing or different destinations locally without transmitting their body or token', async () => {
    const { service, pouchDB, publicFormAccess } = createService();
    await seed(pouchDB, 'legacy');
    await seed(pouchDB, 'other-api');
    await seed(pouchDB, 'other-consumer');
    await pouchDB.put({ ...await pouchDB.get('legacy'), destination: undefined });
    await pouchDB.put({ ...await pouchDB.get('other-api'), destination: { apiBaseUrl: 'https://other.test', consumerAppId: 'test-consumer' } });
    await pouchDB.put({ ...await pouchDB.get('other-consumer'), destination: { apiBaseUrl: 'https://bff.test', consumerAppId: 'other-consumer' } });
    fetchSpy = spyOn(window, 'fetch');
    await service.flushPendingAnswers();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(publicFormAccess.openCatalogForm).not.toHaveBeenCalled();
    expect(pouchDB.dump().length).toBe(3);
    expect(pouchDB.dump().every(doc => doc.formAnswers.Q01 === '' && doc.responseSubmissionToken === 'token')).toBeTrue();
  });

  it('refuses to reuse an already-open queue after runtime destination changes', async () => {
    const { service, pouchDB } = createService();
    await seed(pouchDB, 'pending');
    await service.getPublicCapture('form-123', 'token');
    (service as any).configService.getApiBaseUrl = () => 'https://other.test';
    fetchSpy = spyOn(window, 'fetch');
    await expectAsync(service.flushPendingAnswers()).toBeRejectedWithError(/destination changed/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await pouchDB.get('pending')).syncStatus).toBe('pending');
  });

  it('checks the context again immediately before fetch after endpoint lookup changes it', async () => {
    const { service, pouchDB } = createService();
    await seed(pouchDB, 'pending');
    (service as any).endpointsService.getEndpoints = async () => {
      (service as any).configService.getConsumerAppId = () => 'other-consumer';
      return { submitFormAnswers: '/answers' };
    };
    fetchSpy = spyOn(window, 'fetch');
    await service.flushPendingAnswers();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await pouchDB.get('pending')).formAnswers).toEqual({ Q01: '' });
  });

  it('recovers one durable capture after reload and never overwrites or resends it as a new localId', async () => {
    const first = createService();
    const permission = { responseSubmissionToken: 'one-permission', responseSubmissionExpiresAt: new Date(Date.now() + 60000).toISOString(), accessSource: 'catalog' as const };
    fetchSpy = spyOn(window, 'fetch').and.resolveTo(jsonResponse({}, 503));
    const saved = await first.service.addPublicFormAnswersFromFormly('form-123', { Q01: 'first answer' }, [], permission);
    const reloaded = createService({ pouchDB: first.pouchDB });
    expect((await reloaded.service.getPublicCapture('form-123', permission.responseSubmissionToken))?.localId).toBe(saved.localId);
    const duplicate = await reloaded.service.addPublicFormAnswersFromFormly('form-123', { Q01: 'changed answer' }, [], permission);
    expect(duplicate.localId).toBe(saved.localId);
    expect(first.pouchDB.dump().length).toBe(1);
    expect(first.pouchDB.dump()[0].formAnswers).toEqual({ Q01: 'first answer' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('atomically shares capture identity across two service instances for the same permission', async () => {
    const first = createService({ apiBaseUrl: null });
    const second = createService({ apiBaseUrl: null, pouchDB: first.pouchDB });
    const permission = { responseSubmissionToken: 'same-permission' };
    const receipts = await Promise.all([
      first.service.addPublicFormAnswersFromFormly('form', { Q: 'one' }, [], permission),
      second.service.addPublicFormAnswersFromFormly('form', { Q: 'two' }, [], permission),
    ]);
    expect(receipts[0].localId).toBe(receipts[1].localId);
    expect(first.pouchDB.dump().length).toBe(1);
  });

  it('removes only explicitly confirmed bodies seven days after syncedAt, retaining receipts and uncertain captures', async () => {
    const { service, pouchDB } = createService();
    (service as any).isBrowserOnline = () => false;
    const oldDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    for (const id of ['old-confirmed', 'recently-confirmed', 'uncertain', 'bad-date', 'no-receipt']) await seed(pouchDB, id);
    await pouchDB.put({ ...await pouchDB.get('old-confirmed'), syncStatus: 'synced', syncedAt: oldDate, storedId: 'receipt-1' });
    await pouchDB.put({ ...await pouchDB.get('recently-confirmed'), syncStatus: 'synced', submittedAt: oldDate, syncedAt: new Date().toISOString(), storedId: 'receipt-2' });
    await pouchDB.put({ ...await pouchDB.get('uncertain'), syncStatus: 'error', syncedAt: oldDate, lastSubmissionAttemptAt: oldDate });
    await pouchDB.put({ ...await pouchDB.get('bad-date'), syncStatus: 'synced', syncedAt: 'invalid-date', storedId: 'receipt-3' });
    await pouchDB.put({ ...await pouchDB.get('no-receipt'), syncStatus: 'synced', syncedAt: oldDate });
    await service.flushPendingAnswers();
    const old = await pouchDB.get('old-confirmed');
    expect(old.formAnswers).toBeUndefined();
    expect(old.storedId).toBe('receipt-1');
    expect(old.syncedAt).toBe(oldDate);
    for (const id of ['recently-confirmed', 'uncertain', 'bad-date', 'no-receipt']) expect((await pouchDB.get(id)).formAnswers).toEqual({ Q01: '' });
    expect(pouchDB.dump().length).toBe(5);
    expect(service.getSyncStateSnapshot().message).toContain('after 7 days');
  });

  it('independent V09: expired confirmed bodies are no longer readable from older real IndexedDB revisions', async () => {
    const { default: PouchDBConstructor } = await import('pouchdb');
    const database = new PouchDBConstructor(`retention-independent-${crypto.randomUUID()}`);
    const { service } = createService();
    (service as any).localPouchDB = {
      list: async () => (await database.allDocs({include_docs:true})).rows.map(row=>row.doc),
      get: database.get.bind(database),put: database.put.bind(database),compact:()=>database.compact()
    };
    (service as any).isBrowserOnline = () => false;
    try {
      const original = await database.put({ _id: 'synthetic-confirmed', type: 'public-form-answer',
        destination: { apiBaseUrl: 'https://bff.test', consumerAppId: 'test-consumer' },
        syncStatus: 'synced', storedId: 'synthetic-receipt',
        syncedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
        formAnswers: { Q: 'Synthetic confirmed body' },
      });
      await database.put({ _id: 'synthetic-pending', type: 'public-form-answer', syncStatus: 'pending',
        formAnswers: { Q: 'Synthetic pending body' },
      });
      await service.flushPendingAnswers();
      const receipt = await database.get<any>('synthetic-confirmed');
      expect(receipt.formAnswers).toBeUndefined();
      expect(receipt.storedId).toBe('synthetic-receipt');
      await expectAsync(database.get('synthetic-confirmed', { rev: original.rev }))
        .toBeRejectedWith(jasmine.objectContaining({ status: 404 }));
      expect((await database.get<any>('synthetic-pending')).formAnswers).toEqual({ Q: 'Synthetic pending body' });
    } finally { await database.destroy(); }
  });

  it('independent V09: retries failed compaction without losing pending bodies or confirming removal early', async () => {
    const { default: PouchDBConstructor } = await import('pouchdb');
    const database = new PouchDBConstructor(`retention-retry-independent-${crypto.randomUUID()}`);
    const { service } = createService();
    (service as any).localPouchDB = {
      list: async () => (await database.allDocs({include_docs:true})).rows.map(row=>row.doc),
      get: database.get.bind(database),put: database.put.bind(database),compact:()=>database.compact()
    };
    (service as any).isBrowserOnline = () => false;
    try {
      const original = await database.put({ _id: 'synthetic-confirmed', type: 'public-form-answer',
        destination: { apiBaseUrl: 'https://bff.test', consumerAppId: 'test-consumer' },
        syncStatus: 'synced', storedId: 'synthetic-receipt',
        syncedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
        formAnswers: { Q: 'Synthetic confirmed body' },
      });
      await database.put({ _id: 'synthetic-pending', type: 'public-form-answer', syncStatus: 'pending',
        formAnswers: { Q: 'Synthetic pending body' }, responseSubmissionToken: 'synthetic-pending-token',
      });
      const compact = spyOn(database, 'compact').and.callFake(() => Promise.reject(new Error('Synthetic compaction failure')));
      await expectAsync(service.flushPendingAnswers()).toBeRejectedWithError('Synthetic compaction failure');
      const incomplete = await database.get<any>('synthetic-confirmed');
      expect(incomplete.formAnswers).toBeUndefined();
      expect(incomplete.bodyRemovedAt).toBeUndefined();
      expect((await database.get<any>('synthetic-confirmed', { rev: original.rev })).formAnswers)
        .toEqual({ Q: 'Synthetic confirmed body' });
      compact.and.callThrough();
      await service.flushPendingAnswers();
      expect(compact).toHaveBeenCalledTimes(2);
      const receipt = await database.get<any>('synthetic-confirmed');
      expect(receipt.storedId).toBe('synthetic-receipt');
      expect(Number.isFinite(Date.parse(receipt.bodyRemovedAt))).toBeTrue();
      await expectAsync(database.get('synthetic-confirmed', { rev: original.rev }))
        .toBeRejectedWith(jasmine.objectContaining({ status: 404 }));
      const pending = await database.get<any>('synthetic-pending');
      expect(pending.formAnswers).toEqual({ Q: 'Synthetic pending body' });
      expect(pending.responseSubmissionToken).toBe('synthetic-pending-token');
    } finally { await database.destroy(); }
  });

  it('opens separate real databases for different destinations and leaves the unscoped legacy database untouched', async () => {
    const { default: PouchDBConstructor } = await import('pouchdb');
    const baseName = `answer-context-test-${crypto.randomUUID()}`;
    const legacy = new PouchDBConstructor(baseName);
    await legacy.put({ _id: 'legacy-pending', type: 'public-form-answer', formAnswers: { Q: 'keep' } });
    const opened: PouchDB.Database[] = [];
    try {
      for (const apiBaseUrl of ['https://first.test', 'https://second.test']) {
        const { service } = createService({ apiBaseUrl });
        (service as any).localPouchDB = null;
        (service as any).configService.getPouchDBConfig = () => ({ localAnswersStoreName: baseName });
        const database = await (service as any).getLocalPouchDB() as PouchDB.Database;
        const destination=publicRuntimeContextKey({apiBaseUrl,consumerAppId:'test-consumer'});
        expect(await (database as any).list()).toEqual([]);
        await database.put({_id:'probe',destination});
        await database.close();
        const raw=new PouchDBConstructor(baseName+':'+destination);
        opened.push(raw);
        expect((await raw.get<{destination:string}>('probe')).destination).toBe(destination);
      }
      expect((await opened[0].info()).db_name).not.toBe((await opened[1].info()).db_name);
      expect((await legacy.get<any>('legacy-pending')).formAnswers).toEqual({ Q: 'keep' });
    } finally {
      await Promise.all([...opened, legacy].map(database => database.destroy()));
    }
  });
});
