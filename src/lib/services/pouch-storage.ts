import {StorageConflict, type StorageAdapter, type Entry} from 'formly-form-utils/core';

export const pouchStorage:StorageAdapter={
  async open<T extends object>(name:string){
    const {default:Database}=await import('pouchdb');
    const db=new Database<T>(name);
    const unpack=(document:T & {_id:string;_rev:string}):Entry<T>=>{
      const {_id:key,_rev:revision,...value}=document;
      return {key,revision,value:value as unknown as T};
    };
    return {
      async read(key:string){
        try{return unpack(await db.get(key));}
        catch(error){if((error as {status?:number}).status===404)return undefined;throw error;}
      },
      async write(key:string,value:T,revision?:string){
        try{return (await db.put({...value,_id:key,...(revision?{_rev:revision}:{})})).rev;}
        catch(error){if((error as {status?:number}).status===409)throw new StorageConflict();throw error;}
      },
      async remove(key:string,revision:string){
        try{await db.remove(key,revision);}
        catch(error){if((error as {status?:number}).status===409)throw new StorageConflict();throw error;}
      },
      async entries(){return (await db.allDocs({include_docs:true})).rows.flatMap(row=>row.doc?[unpack(row.doc)]:[]);},
      async compact(){await db.compact();},
      async close(){await db.close();}
    };
  }
};
