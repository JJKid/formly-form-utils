import { HttpClient } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { ConfigService } from './config.service';
import { PublicRuntimeEndpointsService } from './public-runtime-endpoints.service';

describe('PublicRuntimeEndpointsService recovery', () => {
  it('shares an in-flight failure but retries discovery on the next request', async () => {
    const endpoints = { renewCatalogAccess: '/renew', listPublishedForms: '/catalog',
      openPublishedForm: '/open/:id', exchangeSharedLinkCode: '/exchange',
      getFormDefinition: '/forms/:id', submitFormAnswers: '/answers' };
    const http = jasmine.createSpyObj<HttpClient>('HttpClient', ['get']);
    http.get.and.returnValue(throwError(() => new Error('Temporary network failure')));
    const config = new ConfigService({ bff: { apiBaseUrl: 'https://bff.test' } }, null);
    const service = new PublicRuntimeEndpointsService(http, config);
    await Promise.all([
      expectAsync(service.getEndpoints()).toBeRejectedWithError('Temporary network failure'),
      expectAsync(service.getEndpoints()).toBeRejectedWithError('Temporary network failure'),
    ]);
    expect(http.get).toHaveBeenCalledTimes(1);
    http.get.and.returnValue(of({ endpoints }));
    await expectAsync(service.getEndpoints()).toBeResolvedTo(endpoints);
    await expectAsync(service.getEndpoints()).toBeResolvedTo(endpoints);
    expect(http.get).toHaveBeenCalledTimes(2);
  });
});
