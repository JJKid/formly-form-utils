import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ConfigService } from './config.service';
import { PublicCatalogAccessService, PublicCatalogAccessStatus } from './public-catalog-access.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';

describe('PublicCatalogAccessService', () => {
  const storageKey = `formly.publicCatalog.${encodeURIComponent(JSON.stringify(['https://bff.test', 'consumer-app']))}.refreshToken`;
  let service: PublicCatalogAccessService;
  let httpMock: HttpTestingController;
  let configService: jasmine.SpyObj<ConfigService>;
  let statuses: PublicCatalogAccessStatus[];

  beforeEach(() => {
    configService = jasmine.createSpyObj<ConfigService>('ConfigService', [
      'getApiBaseUrl',
      'getCatalogBootstrapToken',
      'getPublicCatalogTokenStorageMode',
      'getConsumerAppId',
    ]);
    configService.getApiBaseUrl.and.returnValue('https://bff.test');
    configService.getCatalogBootstrapToken.and.returnValue('configured-bootstrap-token');
    configService.getPublicCatalogTokenStorageMode.and.returnValue('local');
    configService.getConsumerAppId.and.returnValue('consumer-app');

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ConfigService, useValue: configService },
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

    window.localStorage.removeItem(storageKey);
    window.sessionStorage.removeItem(storageKey);
    service = TestBed.inject(PublicCatalogAccessService);
    httpMock = TestBed.inject(HttpTestingController);
    statuses = [];
    service.status$.subscribe((status) => statuses.push(status));
  });

  afterEach(() => {
    httpMock.verify();
    service.clearStoredCatalogTokens();
  });

  function futureDate(minutesFromNow: number): string {
    return new Date(Date.now() + minutesFromNow * 60 * 1000).toISOString();
  }

  async function waitForAsyncRequestSetup(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  async function flushCatalogAccess(
    readToken = 'catalog-access-token',
    refreshToken = 'rotated-refresh-token',
  ): Promise<void> {
    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    expect(request.request.method).toBe('POST');
    request.flush({
      catalogAccess: {
        consumerAppId: 'consumer-app',
        catalogAccessToken: readToken,
        catalogAccessTokenExpiresAt: futureDate(60),
        catalogRefreshToken: refreshToken,
        catalogRefreshTokenExpiresAt: futureDate(24 * 60),
        refreshExpiresSoon: false,
        daysUntilRefreshExpiration: 30,
      },
    });
  }

  it('renews catalog access with the configured catalogBootstrapToken and stores the rotated token', async () => {
    const tokenPromise = service.getCatalogAccessToken();

    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    expect(request.request.body).toEqual({ catalogBootstrapToken: 'configured-bootstrap-token' });
    request.flush({
      catalogAccess: {
        consumerAppId: 'consumer-app',
        catalogAccessToken: 'catalog-access-token',
        catalogAccessTokenExpiresAt: futureDate(60),
        catalogRefreshToken: 'rotated-refresh-token',
        catalogRefreshTokenExpiresAt: futureDate(24 * 60),
        refreshExpiresSoon: false,
        daysUntilRefreshExpiration: 30,
      },
    });

    await expectAsync(tokenPromise).toBeResolvedTo('catalog-access-token');
    expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')).toEqual(jasmine.objectContaining({
      token: 'rotated-refresh-token',
    }));
    expect(statuses.map((status) => status.state)).toContain('renewing');
    expect(statuses[statuses.length - 1]).toEqual(jasmine.objectContaining({
      state: 'ready',
      consumerAppId: 'consumer-app',
      refreshExpiresSoon: false,
    }));
  });

  it('returns the cached catalogAccessToken while it is still valid', async () => {
    const firstToken = service.getCatalogAccessToken();
    await flushCatalogAccess('catalog-access-token');
    await expectAsync(firstToken).toBeResolvedTo('catalog-access-token');

    await expectAsync(service.getCatalogAccessToken()).toBeResolvedTo('catalog-access-token');
    httpMock.expectNone('https://bff.test/public/apps/consumer-app/catalog/renew');
  });

  it('uses a stored catalogRefreshToken when requesting a new catalogAccessToken', async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({
      token: 'stored-refresh-token',
      expiresAt: futureDate(24 * 60),
    }));

    const tokenPromise = service.getCatalogAccessToken();

    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    expect(request.request.body).toEqual({ catalogRefreshToken: 'stored-refresh-token' });
    request.flush({
      catalogAccess: {
        consumerAppId: 'consumer-app',
        catalogAccessToken: 'access-token-from-stored-refresh',
        catalogAccessTokenExpiresAt: futureDate(60),
        catalogRefreshToken: 'rotated-from-stored-refresh',
        catalogRefreshTokenExpiresAt: futureDate(24 * 60),
        refreshExpiresSoon: true,
        daysUntilRefreshExpiration: 2,
      },
    });

    await expectAsync(tokenPromise).toBeResolvedTo('access-token-from-stored-refresh');
    expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')).toEqual(jasmine.objectContaining({
      token: 'rotated-from-stored-refresh',
    }));
    expect(statuses[statuses.length - 1]).toEqual(jasmine.objectContaining({
      state: 'ready',
      refreshExpiresSoon: true,
      daysUntilRefreshExpiration: 2,
    }));
  });

  it('starts a new chain with the configured bootstrap after a stored rotating token is rejected', async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({ token: 'used-refresh-token', expiresAt: futureDate(60) }));
    const tokenPromise = service.getCatalogAccessToken();
    await waitForAsyncRequestSetup();
    const renewal = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    expect(renewal.request.body).toEqual({ catalogRefreshToken: 'used-refresh-token' });
    renewal.flush({ message: 'already used' }, { status: 403, statusText: 'Forbidden' });
    await waitForAsyncRequestSetup();
    const bootstrap = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    expect(bootstrap.request.body).toEqual({ catalogBootstrapToken: 'configured-bootstrap-token' });
    bootstrap.flush({ catalogAccess: {
      consumerAppId: 'consumer-app', catalogAccessToken: 'new-access-token',
      catalogAccessTokenExpiresAt: futureDate(60), catalogRefreshToken: 'new-chain-refresh-token',
      catalogRefreshTokenExpiresAt: futureDate(1440), refreshExpiresSoon: false, daysUntilRefreshExpiration: 1,
    } });
    await expectAsync(tokenPromise).toBeResolvedTo('new-access-token');
    expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').token).toBe('new-chain-refresh-token');
  });

  it('marks catalog access invalid when the backend rejects refresh', async () => {
    const tokenPromise = service.getCatalogAccessToken();
    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    request.flush({ message: 'forbidden' }, { status: 403, statusText: 'Forbidden' });

    await expectAsync(tokenPromise).toBeRejected();
    expect(statuses[statuses.length - 1]).toEqual(jasmine.objectContaining({
      state: 'invalid',
      consumerAppId: 'consumer-app',
    }));
  });

  it('treats absent, malformed and expired dates as expired instead of indefinite access', () => {
    for (const value of [undefined, null, '', 'invalid-date', '2000-01-01T00:00:00Z']) {
      expect((service as any).isExpired(value)).toBeTrue();
    }
    expect((service as any).isExpired(futureDate(60))).toBeFalse();
  });

  it('rejects renewal responses with invalid expiration or a different consumer', async () => {
    for (const invalid of [
      { catalogAccessTokenExpiresAt: 'invalid-date' },
      { catalogRefreshTokenExpiresAt: undefined },
      { consumerAppId: 'other-consumer' },
    ]) {
      const request = service.getCatalogAccessToken();
      await waitForAsyncRequestSetup();
      httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew').flush({ catalogAccess: {
        consumerAppId: 'consumer-app', catalogAccessToken: 'access', catalogRefreshToken: 'refresh',
        catalogAccessTokenExpiresAt: futureDate(60), catalogRefreshTokenExpiresAt: futureDate(1440), ...invalid,
      } });
      await expectAsync(request).toBeRejectedWithError(/invalid tokens, expiration dates or consumer context/);
      expect(window.localStorage.getItem(storageKey)).toBeNull();
    }
  });

  it('does not reuse a stored token with an invalid expiry', async () => {
    window.localStorage.setItem(storageKey, JSON.stringify({ token: 'old-token', expiresAt: 'invalid-date' }));
    const request = service.getCatalogAccessToken();
    await waitForAsyncRequestSetup();
    const renewal = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    expect(renewal.request.body).toEqual({ catalogBootstrapToken: 'configured-bootstrap-token' });
    renewal.flush({}, { status: 503, statusText: 'Unavailable' });
    await expectAsync(request).toBeRejected();
    expect(window.localStorage.getItem(storageKey)).toBeNull();
  });

  it('partitions persisted refresh tokens by API and resets the memory cache when context changes', async () => {
    const first = service.getCatalogAccessToken();
    await flushCatalogAccess('first-access', 'first-refresh');
    await first;
    configService.getApiBaseUrl.and.returnValue('https://other.test');
    const second = service.getCatalogAccessToken();
    await waitForAsyncRequestSetup();
    const renewal = httpMock.expectOne('https://other.test/public/apps/consumer-app/catalog/renew');
    expect(renewal.request.body).toEqual({ catalogBootstrapToken: 'configured-bootstrap-token' });
    renewal.flush({}, { status: 403, statusText: 'Forbidden' });
    await expectAsync(second).toBeRejected();
    expect(JSON.parse(window.localStorage.getItem(storageKey)!).token).toBe('first-refresh');
    window.localStorage.removeItem(storageKey);
  });

  it('does not install a late renewal response into a different runtime context', async () => {
    const first = service.getCatalogAccessToken();
    await waitForAsyncRequestSetup();
    const request = httpMock.expectOne('https://bff.test/public/apps/consumer-app/catalog/renew');
    configService.getConsumerAppId.and.returnValue('other-consumer');
    request.flush({ catalogAccess: { consumerAppId: 'consumer-app', catalogAccessToken: 'old-access', catalogRefreshToken: 'old-refresh', catalogAccessTokenExpiresAt: futureDate(60), catalogRefreshTokenExpiresAt: futureDate(1440) } });
    await expectAsync(first).toBeRejectedWithError(/runtime context changed/);
    expect((service as any).catalogAccessToken).toBeNull();
  });
});
