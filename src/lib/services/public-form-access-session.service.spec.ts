import { ConfigService } from './config.service';
import { FormlyRuntimeLoggerService } from './formly-runtime-logger.service';
import { PublicFormAccessSessionService } from './public-form-access-session.service';
import { PublicFormAccessSession } from '../interfaces/public-form-access.interface';

describe('Public form session reload', () => {
  const logger = jasmine.createSpyObj<FormlyRuntimeLoggerService>('Logger', ['warn']);
  const config = new ConfigService({ bff: { apiBaseUrl: 'https://bff.test', consumerAppId: 'session-reload-test',
    publicFormAccessSessionStorage: 'session' } }, null);
  const session: PublicFormAccessSession = { formId: 'form-example', accessSource: 'shared-link',
    formReadToken: 'read-example', formReadExpiresAt: '2099-01-01T00:00:00Z',
    responseSubmissionToken: 'submit-example', responseSubmissionExpiresAt: '2099-01-01T00:00:00Z',
    permissions: { canReadForm: true, canSubmitAnswers: true }, responsePolicy: { allowMultipleResponses: false } };

  afterEach(() => new PublicFormAccessSessionService(config, logger).clearSession(session.formId));

  it('restores the shared-link permission from sessionStorage in a new service instance', () => {
    new PublicFormAccessSessionService(config, logger).setSession(session);
    expect(new PublicFormAccessSessionService(config, logger).getSession(session.formId)).toEqual(session);
  });

  it('does not reuse a session from another API with the same form identifier', () => {
    new PublicFormAccessSessionService(config, logger).setSession(session);
    const otherConfig = new ConfigService({ bff: { apiBaseUrl: 'https://other-bff.test',
      consumerAppId: 'session-reload-test', publicFormAccessSessionStorage: 'session' } }, null);
    expect(new PublicFormAccessSessionService(otherConfig, logger).getSession(session.formId)).toBeNull();
  });

  it('rejects malformed expiration dates instead of treating NaN as a valid expiration', () => {
    const service = new PublicFormAccessSessionService(config, logger);
    service.setSession({ ...session, responseSubmissionExpiresAt: 'not-a-date' });
    expect(service.getSession(session.formId)).toBeNull();
  });

  it('invalidates the in-memory formId cache when either runtime API or consumer changes', () => {
    for (const changed of [{ apiBaseUrl: 'https://other.test' }, { consumerAppId: 'other-consumer' }]) {
      const runtime = { bff: { apiBaseUrl: 'https://bff.test', consumerAppId: 'memory-context-test', publicFormAccessSessionStorage: 'memory' as const } };
      const service = new PublicFormAccessSessionService(new ConfigService(runtime, null), logger);
      service.setSession(session);
      expect(service.getSession(session.formId)).toEqual(session);
      Object.assign(runtime.bff, changed);
      expect(service.getSession(session.formId)).toBeNull();
      expect((service as any).sessionMap.size).toBe(0);
    }
  });
});
