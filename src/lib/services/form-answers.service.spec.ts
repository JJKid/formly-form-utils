import PouchDB from '#utils-pouchdb';
import { ConfigService } from './config.service';
import { FormAnswersService } from './form-answers.service';

describe('FormAnswersService', () => {
  let service: FormAnswersService;
  let database: PouchDB.Database<{ formFilename: string; formAnswers: unknown }>;

  beforeEach(() => {
    const name = `utils-test-${globalThis.crypto.randomUUID()}`;
    database = new PouchDB(name);
    service = new FormAnswersService(new ConfigService({
      pouchDB: { localAnswersDb: name, localFormsCatalogDb: '', remote: '' },
      mongoDB: { baseURL: '' },
    }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.destroy();
  });

  it('saves two submissions with the same timestamp without overwriting the first', async () => {
    const timestamp = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(timestamp);

    const results = await Promise.all([
      service.addPublicFormAnswers('survey', { Q1: 'first' }),
      service.addPublicFormAnswersFromFormly('survey', { Q1: 'second' }),
    ]);
    const { rows } = await database.allDocs({ include_docs: true });

    expect(rows.length).toBe(2);
    expect(rows[0].id).toBe(`formAnswers:${timestamp}`);
    expect(rows.map(row => row.doc?.formFilename)).toEqual(['survey', 'survey']);
    expect(rows.map(row => row.doc?.formAnswers)).toEqual(expect.arrayContaining([
      { Q1: 'first' }, { Q1: 'second' },
    ]));
    expect(results).toHaveLength(2);
    expect(results).toEqual(expect.arrayContaining(rows.map(row =>
      `Saved form answers: ${row.id} Revision: ${row.value.rev}`,
    )));
  });
});
