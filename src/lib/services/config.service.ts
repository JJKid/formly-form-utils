import { Injectable, Inject } from '@angular/core';
import { DB_CONFIG } from '../tokens/db-config.token';
import { DBConfig, MongoDBConfig, PouchDBConfig } from '../tokens/db-config.interface';

@Injectable({
  providedIn: 'root'
})
export class ConfigService {
  private readonly dbConfig: Partial<DBConfig>;

  constructor(@Inject(DB_CONFIG) config: DBConfig | null) {
    this.dbConfig = config ?? {};
  }

  getPouchDBConfig(): PouchDBConfig | undefined {
    return this.dbConfig.pouchDB;
  }

  getMongoDBConfig(): MongoDBConfig | undefined {
    return this.dbConfig.mongoDB;
  }
}
