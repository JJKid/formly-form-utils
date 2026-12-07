import { HttpClient, provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import PouchDB from '#utils-pouchdb';
import { ConfigService } from './config.service';
import { FormCatalogService } from './form-catalog.service';

describe('FormCatalogService', () => {
  it('reads an IndexedDB catalog created before the service started', async () => {
    const name = `utils-catalog-${globalThis.crypto.randomUUID()}`;
    const database = new PouchDB(name);
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const config = new ConfigService({
      pouchDB: { localFormsCatalogDb: name, localAnswersDb: '', remote: '' },
      mongoDB: { baseURL: location.origin },
    });

    try {
      await database.put({
        _id: 'questionnaire:survey',
        formId: 'survey',
        type: 'questionnaire',
        projectId: 'project',
        title: 'Saved questionnaire',
        formlyFields: [],
      });

      const service = new FormCatalogService(TestBed.inject(HttpClient), config);
      const items = await service.listByProject('project');
      expect(items.map((item) => item.id)).toEqual(['survey']);
    } finally {
      await database.destroy();
    }
  });
});
