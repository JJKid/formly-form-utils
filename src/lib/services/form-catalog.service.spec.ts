import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import type PouchDB from 'pouchdb';
import { ConfigService } from './config.service';
import { FormCatalogService } from './form-catalog.service';
import { PublicFormAccessService } from './public-form-access.service';
import { PublicFormAccessSessionService } from './public-form-access-session.service';
import { PublicCatalogAccessService } from './public-catalog-access.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { PublicFormAccessSession } from '../interfaces/public-form-access.interface';

describe('Executable offline forms', () => {
  let service: FormCatalogService;
  let access: PublicFormAccessService;
  let sessions: PublicFormAccessSessionService;
  let http: jasmine.SpyObj<HttpClient>;
  let online: jasmine.Spy;
  let database: { get: jasmine.Spy; put: jasmine.Spy; allDocs: jasmine.Spy; bulkDocs: jasmine.Spy };
  let config: ConfigService;
  let catalogAccess: jasmine.SpyObj<PublicCatalogAccessService>;
  let session: PublicFormAccessSession;
  const definition = { formId: 'form-example', publicationVersionId: 'version-one', title: 'Survey', projectId: 'project-example',
    formlyFields: [{ key: 'Q01', type: 'input', props: { label: 'Question 1' } }] };

  beforeEach(() => {
    online = spyOnProperty(navigator, 'onLine', 'get').and.returnValue(true);
    config = new ConfigService({ bff: { apiBaseUrl: 'https://bff.test', consumerAppId: 'offline-test',
      publicFormAccessSessionStorage: 'memory' }, pouchDB: {
        localFormsCatalogStoreName: 'offline-test', localAnswersStoreName: 'answers-test',
      } }, null);
    const logger = jasmine.createSpyObj<FormlyRuntimeLoggerService>('Logger', ['debug', 'error', 'warn']);
    catalogAccess = jasmine.createSpyObj<PublicCatalogAccessService>('CatalogAccess', ['getCatalogAccessToken']);
    catalogAccess.getCatalogAccessToken.and.resolveTo('catalog-test');
    const endpoints = jasmine.createSpyObj<PublicRuntimeEndpointsService>('Endpoints', ['getEndpoints']);
    http = jasmine.createSpyObj<HttpClient>('HttpClient', ['get']);
    sessions = new PublicFormAccessSessionService(config, logger);
    access = new PublicFormAccessService(http, config, catalogAccess, sessions, endpoints);
    service = new FormCatalogService(http, config, catalogAccess, endpoints, logger, access);
    session = { formId: definition.formId, publicationVersionId: definition.publicationVersionId, accessSource: 'catalog', formReadToken: 'read-example',
      responseSubmissionToken: 'submit-example', formReadExpiresAt: new Date(Date.now() + 60000).toISOString(),
      responseSubmissionExpiresAt: new Date(Date.now() + 120000).toISOString(),
      permissions: { canReadForm: true, canSubmitAnswers: true }, responsePolicy: { allowMultipleResponses: false } };
    sessions.setSession(session);
    const docs = new Map<string, unknown>();
    database = {
      get: jasmine.createSpy('get').and.callFake(async (id: string) => {
        if (!docs.has(id)) throw { status: 404 };
        return structuredClone(docs.get(id));
      }),
      put: jasmine.createSpy('put').and.callFake(async (doc: { _id: string }) => {
        docs.set(doc._id, structuredClone(doc)); return { ok: true, id: doc._id, rev: '1-test' };
      }),
      allDocs: jasmine.createSpy('allDocs').and.callFake(async () => ({
        rows: [...docs.values()].map(doc => ({ doc: structuredClone(doc) })),
      })),
      bulkDocs: jasmine.createSpy('bulkDocs').and.callFake(async (values: { _id: string; _deleted?: boolean }[]) => {
        for (const value of values) {
          if (value._deleted) docs.delete(value._id);
          else docs.set(value._id, structuredClone(value));
        }
        return values.map(value => ({ ok: true, id: value._id, rev: '1-test' }));
      }),
    };
    (service as unknown as { localPouchDB: unknown }).localPouchDB = {
      get:database.get,put:database.put,saveChanges:database.bulkDocs,
      list:async ()=>(await database.allDocs({include_docs:true})).rows.map((row:{doc:unknown})=>row.doc),
    };
    spyOn(service, 'fetchCatalog').and.resolveTo([{ id: definition.formId, title: 'Survey', projectId: 'project-example',
      formlyFields: [], updatedAt: '2026-01-01T00:00:00Z', sourceHash: 'metadata-only' }]);
    spyOn(access, 'fetchFormDefinition').and.resolveTo(definition);
  });

  it('downloads fields, then reopens them offline with a current permission and no remote request', async () => {
    await expectAsync(service.downloadCatalogForOffline({})).toBeResolvedTo(1);
    expect(access.fetchFormDefinition).toHaveBeenCalledOnceWith(definition.formId, session.formReadToken);
    online.and.returnValue(false);
    await expectAsync(service.loadFormDefinition(definition.formId)).toBeResolvedTo(definition);
    expect(access.fetchFormDefinition).toHaveBeenCalledTimes(1);
    expect(database.put.calls.mostRecent().args[0].definition.formlyFields).toEqual(definition.formlyFields);
  });

  it('does not open a cached form after its reading permission expires', async () => {
    await service.downloadCatalogForOffline({});
    sessions.setSession({ ...session, formReadExpiresAt: new Date(Date.now() - 1000).toISOString() });
    online.and.returnValue(false);
    await expectAsync(service.loadFormDefinition(definition.formId)).toBeRejectedWithError(/unexpired reading permission/);
    expect(access.fetchFormDefinition).toHaveBeenCalledTimes(1);
  });

  it('does not open cached V1 fields with a newly stored V2 permission while offline', async () => {
    await service.downloadCatalogForOffline({});
    sessions.setSession({ ...session, publicationVersionId: 'version-two' });
    online.and.returnValue(false);
    await expectAsync(service.loadFormDefinition(definition.formId)).toBeRejectedWithError(/publication version/);
  });

  it('returns the permission actually used to read V1 even when another opening stores V2 meanwhile', async () => {
    (access.fetchFormDefinition as jasmine.Spy).and.callFake(async () => {
      sessions.setSession({ ...session, publicationVersionId: 'version-two', responseSubmissionToken: 'submit-v2' });
      return definition;
    });
    const opened = await service.loadFormDefinitionWithAccess(definition.formId);
    expect(opened).toEqual({ definition, accessSession: session });
    expect(opened.accessSession.responseSubmissionToken).toBe('submit-example');
    expect(sessions.getSession(definition.formId)?.responseSubmissionToken).toBe('submit-v2');
    expect(access.fetchFormDefinition).toHaveBeenCalledOnceWith(definition.formId, session.formReadToken);
    expect(JSON.stringify(database.put.calls.mostRecent().args[0])).not.toContain('submit-example');
    expect(JSON.stringify(database.put.calls.mostRecent().args[0])).not.toContain('read-example');
  });

  it('returns matching cached fields and permission together when opening offline', async () => {
    await service.downloadCatalogForOffline({});
    online.and.returnValue(false);
    await expectAsync(service.loadFormDefinitionWithAccess(definition.formId))
      .toBeResolvedTo({ definition, accessSession: session });
    expect(access.fetchFormDefinition).toHaveBeenCalledTimes(1);
  });

  for (const publicationVersionId of ['version-two', undefined]) {
    it(`rejects remote fields with ${publicationVersionId ?? 'no publication version'} before caching or showing them`, async () => {
      (access.fetchFormDefinition as jasmine.Spy).and.resolveTo({ ...definition, publicationVersionId });
      await expectAsync(service.loadFormDefinitionWithAccess(definition.formId))
        .toBeRejectedWithError(/publication version/);
      expect(database.put).not.toHaveBeenCalled();
      expect(sessions.getSession(definition.formId)).toBe(session);
    });
  }

  it('does not announce an offline download with fields from a different permission version', async () => {
    (access.fetchFormDefinition as jasmine.Spy).and.resolveTo({ ...definition, publicationVersionId: 'version-two' });
    await expectAsync(service.downloadCatalogForOffline({})).toBeRejectedWithError(/publication version/);
    expect(service.getSyncStateSnapshot().status).toBe('error');
    expect(database.put).not.toHaveBeenCalled();
  });

  it('does not treat metadata-only catalog entries as downloaded definitions', async () => {
    online.and.returnValue(false);
    await expectAsync(service.loadFormDefinition(definition.formId)).toBeRejectedWithError(/has not been downloaded/);
    expect(access.fetchFormDefinition).not.toHaveBeenCalled();
  });

  it('reports a storage failure instead of announcing a completed download', async () => {
    database.put.and.rejectWith(new Error('Storage full'));
    await expectAsync(service.downloadCatalogForOffline({})).toBeRejectedWithError('Storage full');
    expect(service.getSyncStateSnapshot().status).toBe('error');
  });

  it('does not open a cached form in a new browser session without its permission', async () => {
    await service.downloadCatalogForOffline({});
    sessions.clearSession(definition.formId);
    online.and.returnValue(false);
    await expectAsync(service.loadFormDefinition(definition.formId)).toBeRejectedWithError(/unexpired reading permission/);
  });

  it('does not present failed storage reads as an empty or missing catalog', async () => {
    database.get.and.rejectWith(new Error('Storage is unavailable'));
    database.allDocs.and.rejectWith(new Error('Storage is unavailable'));
    await expectAsync(service.getById('example')).toBeRejectedWithError('Storage is unavailable');
    await expectAsync(service.listByProject()).toBeRejectedWithError('Storage is unavailable');
    expect(service.getSyncStateSnapshot().status).toBe('error');
    expect(database.allDocs).toHaveBeenCalledOnceWith({ include_docs: true });
  });

  it('opens real IndexedDB after a failed initialization and preserves catalog fields', async () => {
    const storage = service as unknown as {
      localPouchDB: PouchDB.Database | null;
      localCatalogDbName: unknown;
      getLocalPouchDB(): Promise<PouchDB.Database | null>;
      upsertMany(items: import('../interfaces/form-catalog.interface').FormCatalogItem[]): Promise<void>;
    };
    storage.localPouchDB = null;
    storage.localCatalogDbName = 123; // Runtime configuration with a non-string name fails in PouchDB.
    await expectAsync(storage.getLocalPouchDB()).toBeResolvedTo(null);
    storage.localCatalogDbName = `catalog-test-${crypto.randomUUID()}`;
    const realDatabase = await storage.getLocalPouchDB();
    expect(realDatabase).not.toBeNull();
    if (!realDatabase) throw new Error('PouchDB did not recover from the first initialization failure.');
    try {
      const item = { id: 'Q01', title: 'Question 1', projectId: 'project-example', description: '',
        updatedAt: '2026-01-01T00:00:00Z', sourceHash: 'test', publicUrl: 'https://example.test/form',
        sharedLinkEnabled: false, visibleInCatalog: false,
        formlyFields: [{ key: 'Q01', defaultValue: 0 }, { key: 'Q02', defaultValue: false }] };
      await storage.upsertMany([item]);
      expect(JSON.parse(JSON.stringify(await service.listByProject()))).toEqual([item]);
      expect(JSON.parse(JSON.stringify(await service.getById(item.id)))).toEqual(item);
    } finally {
      await realDatabase.close();
      const {default:Database}=await import('pouchdb');
      await new Database(String(storage.localCatalogDbName)).destroy();
    }
  });

  it('reconciles an empty successful listing only inside its requested project', async () => {
    const storage = service as unknown as {
      upsertMany(items: import('../interfaces/form-catalog.interface').FormCatalogItem[]): Promise<void>;
    };
    await storage.upsertMany(['project-one', 'project-two'].map(projectId => ({
      id: projectId, projectId, title: projectId, updatedAt: '', sourceHash: '', formlyFields: [],
    })));
    http.get.and.returnValue(of({ forms: [] }));
    await service.fetchCatalogFromApi({ endpointPath: '/catalog', projectId: 'project-one', persistToCache: true });
    expect((await service.listByProject()).map(item => item.id)).toEqual(['project-two']);
  });

  for (const status of [401, 403]) {
    it(`does not return cached metadata after HTTP ${status}`, async () => {
      const storage = service as unknown as {
        upsertMany(items: import('../interfaces/form-catalog.interface').FormCatalogItem[]): Promise<void>;
      };
      await storage.upsertMany([{ id: 'cached', title: 'Cached', projectId: 'project-one',
        updatedAt: '', sourceHash: '', formlyFields: [] }]);
      const error = { status, message: 'Permission rejected' };
      http.get.and.returnValue(throwError(() => error));
      await expectAsync(service.fetchCatalogFromApi({ endpointPath: '/catalog' })).toBeRejectedWith(error);
      expect(service.getSyncStateSnapshot().source).toBe('remote');
      expect(service.getSyncStateSnapshot().status).toBe('error');
    });
  }

  it('does not reuse a catalog database after the API or consumer changes', async () => {
    const name = (service as unknown as { localCatalogDbName: string }).localCatalogDbName;
    expect(name).toContain(encodeURIComponent('https://bff.test'));
    spyOn(config, 'getConsumerAppId').and.returnValue('another-consumer');
    await expectAsync(service.listByProject()).toBeRejectedWithError(/destination changed/);
    await expectAsync(service.fetchCatalogFromApi({ endpointPath: '/catalog' })).toBeRejectedWithError(/destination changed/);
    expect(http.get).not.toHaveBeenCalled();
  });
});

describe('Independent catalog runtime context regressions', () => {
  let service: FormCatalogService;
  let http: HttpTestingController;
  let endpoints: jasmine.SpyObj<PublicRuntimeEndpointsService>;
  let catalogAccess: jasmine.SpyObj<PublicCatalogAccessService>;
  let runtime: { apiBaseUrl: string; consumerAppId: string };
  const routes = { renewCatalogAccess: '/renew', listPublishedForms: '/catalog', openPublishedForm: '/open/:id',
    exchangeSharedLinkCode: '/exchange', getFormDefinition: '/forms/:id', submitFormAnswers: '/answers' };
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  }
  beforeEach(() => {
    spyOnProperty(navigator, 'onLine', 'get').and.returnValue(true);
    runtime = { apiBaseUrl: 'https://old-api.invalid', consumerAppId: 'old-consumer' };
    endpoints = jasmine.createSpyObj<PublicRuntimeEndpointsService>('Endpoints', ['getEndpoints']);
    endpoints.getEndpoints.and.resolveTo(routes);
    catalogAccess = jasmine.createSpyObj<PublicCatalogAccessService>('CatalogAccess', ['getCatalogAccessToken']);
    catalogAccess.getCatalogAccessToken.and.callFake(async () => `synthetic-${runtime.apiBaseUrl}-${runtime.consumerAppId}`);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: ConfigService, useValue: new ConfigService({ bff: runtime, pouchDB: {
        localFormsCatalogStoreName: 'independent-catalog', localAnswersStoreName: 'independent-answers',
      } }, null) },
      { provide: PublicRuntimeEndpointsService, useValue: endpoints },
      { provide: PublicCatalogAccessService, useValue: catalogAccess },
      { provide: PublicFormAccessService, useValue: {} },
      { provide: FormlyRuntimeLoggerService, useValue: jasmine.createSpyObj('Logger', ['debug', 'warn', 'error']) },
    ] });
    service = TestBed.inject(FormCatalogService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  async function waitForRequest() {
    await Promise.resolve();
    await Promise.resolve();
  }
  it('sends exactly one HTTP request when the runtime context is unchanged', async () => {
    const result = service.fetchCatalogFromApi({ persistToCache: false });
    await waitForRequest();
    http.expectOne('https://old-api.invalid/catalog').flush({ forms: [] });
    await expectAsync(result).toBeResolvedTo([]);
  });
  for (const field of ['apiBaseUrl', 'consumerAppId'] as const) {
    for (const boundary of ['endpoints', 'credential'] as const) {
      it(`rejects ${field} changes while awaiting ${boundary} before issuing HTTP`, async () => {
        const entered = deferred<void>();
        const endpointGate = deferred<typeof routes>();
        const tokenGate = deferred<string>();
        if (boundary === 'endpoints') endpoints.getEndpoints.and.callFake(() => {
          entered.resolve(); return endpointGate.promise;
        });
        else catalogAccess.getCatalogAccessToken.and.callFake(() => {
          entered.resolve(); return tokenGate.promise;
        });
        const result = service.fetchCatalogFromApi({ persistToCache: false });
        await entered.promise;
        runtime[field] = field === 'apiBaseUrl' ? 'https://new-api.invalid' : 'new-consumer';
        if (boundary === 'endpoints') endpointGate.resolve(routes);
        else tokenGate.resolve('synthetic-delayed-token');
        await expectAsync(result).toBeRejectedWithError(/context|destination/i);
        http.expectNone(() => true);
      });
    }
    it(`does not return a late response as ready after ${field} changes`, async () => {
      const result = service.fetchCatalogFromApi({ persistToCache: false });
      await waitForRequest();
      const request = http.expectOne('https://old-api.invalid/catalog');
      runtime[field] = field === 'apiBaseUrl' ? 'https://new-api.invalid' : 'new-consumer';
      request.flush({ forms: [{ id: 'synthetic-old-form', title: 'Old context' }] });
      await expectAsync(result).toBeRejectedWithError(/context|destination/i);
      expect(service.getSyncStateSnapshot().status).not.toBe('ready');
    });
  }
});
