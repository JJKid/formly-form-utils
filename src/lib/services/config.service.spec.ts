import { TestBed } from '@angular/core/testing';

import { ConfigService } from './config.service';
import { DB_CONFIG } from '../tokens/db-config.token';

describe('ConfigService', () => {
  let service: ConfigService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: DB_CONFIG, useValue: null }] });
    service = TestBed.inject(ConfigService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
