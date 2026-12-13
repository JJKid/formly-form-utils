/** Storage implementations must reject stale revisions with a conflict. */
export interface Entry<T> { key:string; revision:string; value:T }
export interface DocumentStore<T> {
  read(key:string):Promise<Entry<T>|undefined>;
  write(key:string,value:T,expectedRevision?:string):Promise<string>;
  remove(key:string,expectedRevision:string):Promise<void>;
  entries():Promise<Entry<T>[]>;
  compact?():Promise<void>;
  close():Promise<void>;
}
export interface StorageAdapter {
  open<T extends object>(name:string): Promise<DocumentStore<T>>;
}
export class StorageConflict extends Error {
  readonly status=409;
  constructor(){super('The document was changed by another writer.');}
}
export interface CapturePermission {
  publicationVersionId?:string;
  responseSubmissionToken:string;
  responseSubmissionExpiresAt:string;
  accessSource:'catalog'|'shared-link';
}
export function destinationKey(apiBaseUrl:string,consumerAppId:string):string {
  return encodeURIComponent(JSON.stringify([apiBaseUrl,consumerAppId]));
}

export { normalizeSurveyResponseRecord, serializeFormlyResponses } from './responses';
export * from './pending-answers';
