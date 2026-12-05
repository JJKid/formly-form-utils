export interface PouchDBConfig {
    localAnswersDb: string;
    localFormsCatalogDb: string;
    remote: string;
}
export interface MongoDBConfig {
    baseURL: string;
}
export interface DBConfig {
    pouchDB: PouchDBConfig;
    mongoDB: MongoDBConfig;
}
