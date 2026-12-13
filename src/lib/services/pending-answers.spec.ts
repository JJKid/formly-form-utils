import { PendingAnswers, type PendingPublicAnswer } from 'formly-form-utils/core';

describe('public answer outbox', () => {
  let documents: Map<string, PendingPublicAnswer>;
  let database: any;
  let queue: PendingAnswers;
  beforeEach(() => {
    documents = new Map();
    database = {
      write: async (key: string, value: PendingPublicAnswer) => documents.set(key, value),
      read: async (key: string) => documents.has(key) ? {key, value: documents.get(key), revision: '1'} : undefined,
      remove: async (key: string) => documents.delete(key),
      entries: async () => [...documents].map(([key,value]) => ({key,value,revision: '1'})),
      compact: jasmine.createSpy('compact').and.resolveTo(),
    };
    queue = new PendingAnswers(Promise.resolve(database));
  });
  it('stores an immutable retry payload without a token or authenticated owner', async () => {
    const source = { Q01: 'A1' };
    const id = await queue.add('survey-1', source);
    source.Q01 = 'changed';
    const pending = await queue.read(id);
    expect(JSON.stringify(pending.formAnswers)).toBe('{"Q01":"A1"}');
    expect(Object.keys(pending)).not.toContain('ownerId');
    expect(Date.parse(pending.expiresAt) - Date.parse(pending.createdAt)).toBe(7 * 86400000);
  });
  it('removes a confirmed capture and compacts previous revisions', async () => {
    const id = await queue.add('survey-1', {});
    await queue.remove(id);
    expect(documents.size).toBe(0);
    expect(database.compact).toHaveBeenCalled();
  });
  it('expires only old captures, retaining unexpired pending submissions', async () => {
    const oldId = await queue.add('survey-1', {});
    const currentId = await queue.add('survey-2', {});
    documents.get(oldId)!.expiresAt = '2000-01-01T00:00:00Z';
    await queue.clearExpired();
    expect([...documents.keys()]).toEqual([currentId]);
  });
});
