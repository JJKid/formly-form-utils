import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ConfigService } from './config.service';
import { PublicCatalogAccessService } from './public-catalog-access.service';
import { PublicFormAccessService } from './public-form-access.service';
import { PublicFormAccessSessionService } from './public-form-access-session.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';

describe('PublicFormAccessService', () => {
  let service: PublicFormAccessService;
  let httpMock: HttpTestingController;
  let configService: jasmine.SpyObj<ConfigService>;
  let catalogAccessService: jasmine.SpyObj<PublicCatalogAccessService>;
  let sessionService: jasmine.SpyObj<PublicFormAccessSessionService>;

  beforeEach(() => {
    configService = jasmine.createSpyObj<ConfigService>('ConfigService', [
      'getBffConfig',
      'getApiBaseUrl',
      'getConsumerAppId',
      'getPublicFormAccessSessionStorageMode',
    ]);
    configService.getApiBaseUrl.and.returnValue('https://bff.test');
    configService.getConsumerAppId.and.returnValue('consumer-app');
    configService.getPublicFormAccessSessionStorageMode.and.returnValue('memory');
    catalogAccessService = jasmine.createSpyObj<PublicCatalogAccessService>('PublicCatalogAccessService', [
      'getCatalogAccessToken',
    ]);
    catalogAccessService.getCatalogAccessToken.and.resolveTo('catalog-access-token');
    sessionService = jasmine.createSpyObj<PublicFormAccessSessionService>('PublicFormAccessSessionService', [
      'setSession',
      'getSession',
      'clearSession',
    ]);
    sessionService.getSession.and.returnValue(null);

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ConfigService, useValue: configService },
        { provide: PublicCatalogAccessService, useValue: catalogAccessService },
        { provide: PublicFormAccessSessionService, useValue: sessionService },
        {
          provide: PublicRuntimeEndpointsService,
          useValue: {
            getEndpoints: async () => ({
              renewCatalogAccess: '/public/apps/:consumerAppId/catalog/renew',
              listPublishedForms: '/public/catalog/forms',
              openPublishedForm: '/public/forms/:id/open',
              exchangeSharedLinkCode: '/public/forms/access/exchange',
              getFormDefinition: '/public/forms/:id',
              submitFormAnswers: '/public/forms/answers',
            }),
          },
        },
      ],
    });

    service = TestBed.inject(PublicFormAccessService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  function accessSession(formId = 'form-123') {
    return {
      formId,
      accessSource: 'catalog' as const,
      formReadToken: 'form-read-token',
      formReadExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      responseSubmissionToken: 'response-submission-token',
      responseSubmissionExpiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      permissions: {
        canReadForm: true,
        canSubmitAnswers: true,
      },
      responsePolicy: {
        allowMultipleResponses: false,
        maxResponsesAllowed: 1,
      },
    };
  }

  async function waitForAsyncRequestSetup(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  it('opens a form from the public catalog using the catalogAccessToken', async () => {
    const session = accessSession('form-123');
    const sessionPromise = service.openCatalogForm('form-123');

    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/forms/form-123/open');
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Authorization')).toBe('Bearer catalog-access-token');
    expect(request.request.body).toEqual({});
    request.flush({ accessSession: session });

    await expectAsync(sessionPromise).toBeResolvedTo(session);
    expect(catalogAccessService.getCatalogAccessToken).toHaveBeenCalled();
    expect(sessionService.setSession).toHaveBeenCalledOnceWith(session);
  });

  it('renews a capture permission only when the backend returns its original publication version', async () => {
    const session = { ...accessSession(), publicationVersionId: 'version-one' };
    const pending = service.openCatalogForm('form-123', 'version-one');
    await waitForAsyncRequestSetup();
    httpMock.expectOne('https://bff.test/public/forms/form-123/open').flush({ accessSession: session });
    await expectAsync(pending).toBeResolvedTo(session);
    expect(sessionService.setSession).toHaveBeenCalledOnceWith(session);
  });

  for (const receivedVersion of ['version-two', undefined]) {
    it(`does not replace the stored V1 permission when renewal returns ${receivedVersion ?? 'no version'}`, async () => {
      const original = { ...accessSession(), publicationVersionId: 'version-one' };
      sessionService.getSession.and.returnValue(original);
      const pending = service.openCatalogForm('form-123', 'version-one');
      const rejected = expectAsync(pending).toBeRejectedWithError(/questionnaire changed/);
      await waitForAsyncRequestSetup();
      httpMock.expectOne('https://bff.test/public/forms/form-123/open').flush({
        accessSession: { ...accessSession(), publicationVersionId: receivedVersion, responseSubmissionToken: 'different-token' },
      });
      await rejected;
      expect(sessionService.setSession).not.toHaveBeenCalled();
      expect(sessionService.clearSession).not.toHaveBeenCalled();
      expect(service.getPublicFormAccessSession('form-123')).toBe(original);
    });
  }

  it('exchanges a shared-link entryCode for a runtime access session', async () => {
    spyOn(crypto.subtle, 'digest').and.resolveTo(new Uint8Array(32).buffer);
    const session = accessSession('form-abc');
    const sessionPromise = service.exchangeSharedLink('form-abc', 'ENTRY-42');

    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/forms/access/exchange');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      formId: 'form-abc',
      entryCode: 'ENTRY-42',
      consumerAppId: 'consumer-app',
      exchangeRequestId: jasmine.any(String),
    });
    request.flush({ accessSession: session });

    await expectAsync(sessionPromise).toBeResolvedTo(session);
    expect(catalogAccessService.getCatalogAccessToken).not.toHaveBeenCalled();
    expect(sessionService.setSession).toHaveBeenCalledOnceWith(session);
  });

  it('preserves the shared-link exchange nonce when retrying the same code', async () => {
    const first = await (service as any).exchangeRequestId('https://bff.test', 'form-example', 'test-entry-code');
    expect(await (service as any).exchangeRequestId('https://bff.test', 'form-example', 'test-entry-code')).toBe(first);
  });

  it('reuses a shared-link reading session after reload without opening the catalog', async () => {
    const session = { ...accessSession(), accessSource: 'shared-link' as const };
    sessionService.getSession.and.returnValue(session);
    await expectAsync(service.resumeFormAccess(session.formId)).toBeResolvedTo(session);
    expect(catalogAccessService.getCatalogAccessToken).not.toHaveBeenCalled();
    httpMock.expectNone(() => true);
  });

  it('does not replace an expired shared-link reading permission with a catalog permission', async () => {
    sessionService.getSession.and.returnValue({ ...accessSession(), accessSource: 'shared-link',
      formReadExpiresAt: new Date(Date.now() - 1000).toISOString() });
    await expectAsync(service.resumeFormAccess('form-123')).toBeRejectedWithError(/reading permission expired/);
    expect(catalogAccessService.getCatalogAccessToken).not.toHaveBeenCalled();
  });

  it('cannot create a new permission while offline', async () => {
    spyOnProperty(navigator, 'onLine', 'get').and.returnValue(false);
    await expectAsync(service.resumeFormAccess('form-123')).toBeRejectedWithError(/unexpired reading permission/);
    httpMock.expectNone(() => true);
  });

  it('clears a permission rejected by the backend instead of using it later offline', async () => {
    sessionService.getSession.and.returnValue(accessSession());
    const result = service.fetchFormDefinition('form-123');
    const rejected = expectAsync(result).toBeRejected();
    await waitForAsyncRequestSetup();
    httpMock.expectOne('https://bff.test/public/forms/form-123')
      .flush({}, { status: 403, statusText: 'Forbidden' });
    await rejected;
    expect(sessionService.clearSession).toHaveBeenCalledOnceWith('form-123');
  });

  it('preserves the immutable publication version returned with its fields', async () => {
    const pending = service.fetchFormDefinition('form-123', 'explicit-v1-token');
    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/forms/form-123');
    expect(request.request.headers.get('Authorization')).toBe('Bearer explicit-v1-token');
    request.flush({ form: { _id: 'form-123', filename: 'Survey', publicationVersionId: 'version-one',
      fields: [{ key: 'Q01', type: 'input' }] } });
    const definition = await pending;
    expect(definition.publicationVersionId).toBe('version-one');
    expect(definition.formlyFields).toEqual([{ key: 'Q01', type: 'input' }]);
  });
});
