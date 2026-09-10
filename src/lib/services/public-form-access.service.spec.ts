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
      'getApiBaseUrl',
      'getConsumerAppId',
    ]);
    configService.getApiBaseUrl.and.returnValue('https://bff.test');
    configService.getConsumerAppId.and.returnValue('consumer-app');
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

  it('exchanges a shared-link entryCode for a runtime access session', async () => {
    const session = accessSession('form-abc');
    const sessionPromise = service.exchangeSharedLink('form-abc', 'ENTRY-42');

    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/forms/access/exchange');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      formId: 'form-abc',
      entryCode: 'ENTRY-42',
      consumerAppId: 'consumer-app',
    });
    request.flush({ accessSession: session });

    await expectAsync(sessionPromise).toBeResolvedTo(session);
    expect(catalogAccessService.getCatalogAccessToken).not.toHaveBeenCalled();
    expect(sessionService.setSession).toHaveBeenCalledOnceWith(session);
  });
});
