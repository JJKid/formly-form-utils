import type {StorageAdapter,Entry} from 'formly-form-utils/core';

export type Stored<T>=T & {_id:string;_rev:string};
export type Receipt={id:string;rev:string};
export async function openDocuments<T extends {_id:string;_rev?:string}>(adapter:StorageAdapter,name:string){
  const store=await adapter.open<T>(name);
  const decode=({key,revision,value}:Entry<T>):Stored<T>=>({...value,_id:key,_rev:revision});
  async function put(document:T){
    const {_id,_rev,...value}=document;
    return {id:_id,rev:await store.write(_id,value as T,_rev)};
  }
  return {
    async get(key:string){
      const entry=await store.read(key);
      if(!entry)throw Object.assign(new Error('Missing document'),{status:404});
      return decode(entry);
    },
    put,
    async list(){return (await store.entries()).map(decode);},
    async saveChanges(docs:Array<T & {_deleted?:boolean}>){
      for(const doc of docs){
        if(doc._deleted && doc._rev)await store.remove(doc._id,doc._rev);
        else await put(doc);
      }
    },
    async compact(){await store.compact?.();},
    close:()=>store.close()
  };
}
export type Documents<T extends {_id:string;_rev?:string}>=Awaited<ReturnType<typeof openDocuments<T>>>;
