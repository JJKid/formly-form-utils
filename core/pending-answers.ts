import type { DocumentStore } from './index';
import { normalizeSurveyResponseRecord } from './responses';

export interface PendingPublicAnswer {
  formId: string;
  formAnswers: ReturnType<typeof normalizeSurveyResponseRecord>;
  createdAt: string;
  expiresAt: string;
}

/** Short-lived, anonymous receipts. Never store a token or account in these records. */
export class PendingAnswers {
  constructor(private readonly database: Promise<DocumentStore<PendingPublicAnswer>>,
              private readonly retentionDays = 7) {}

  async add(formId: string, answers: unknown): Promise<string> {
    const key = crypto.randomUUID();
    const now = Date.now();
    const value = { formId, formAnswers: normalizeSurveyResponseRecord(answers),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.retentionDays * 86400000).toISOString() };
    await (await this.database).write(key, value);
    return key;
  }

  async read(key: string) {
    const db = await this.database;
    const entry = await db.read(key);
    if (!entry) throw new Error('Missing pending answer.');
    if (!(Date.parse(entry.value.expiresAt) > Date.now())) {
      await db.remove(key, entry.revision);
      await db.compact?.();
      throw new Error('The pending answer has expired.');
    }
    return { ...entry.value, localId: key };
  }

  async remove(key: string): Promise<void> {
    const db = await this.database;
    const entry = await db.read(key);
    if (!entry) return;
    await db.remove(key, entry.revision);
    await db.compact?.();
  }

  async clearExpired(): Promise<void> {
    const db = await this.database;
    const expired = (await db.entries()).filter(e => !(Date.parse(e.value.expiresAt) > Date.now()));
    for (const entry of expired) await db.remove(entry.key, entry.revision);
    if (expired.length) await db.compact?.();
  }
}
