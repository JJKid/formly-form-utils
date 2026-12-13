import '@angular/compiler';
import assert from 'node:assert/strict';
import {ConfigService,FormCatalogService,FormAnswersService} from '../dist/formly-form-utils/fesm2022/formly-form-utils.mjs';
import {StorageConflict} from '../dist/formly-form-utils/fesm2022/formly-form-utils-core.mjs';
const stores=new Map();
const adapter={
 async open(name){
   if(!stores.has(name))stores.set(name,new Map());
   const rows=stores.get(name);
   return {
     async read(key){return structuredClone(rows.get(key))},
     async write(key,value,expected){
       if(rows.get(key)?.revision!==expected)throw new StorageConflict();
       const revision=crypto.randomUUID();
       rows.set(key,{key,value:structuredClone(value),revision});
       return revision;
     },
     async entries(){return structuredClone([...rows.values()])},
     async remove(key,rev){
       if(!rows.has(key)||rows.get(key).revision!==rev)throw new StorageConflict();
       rows.delete(key);
     },
     async close(){}
   };
 }
};
const probe=await adapter.open('probe');
const rev=await probe.write('one',{n:1});
await assert.rejects(probe.write('one',{},'stale'),StorageConflict);
await probe.remove('one',rev);
assert.equal((await probe.entries()).length,0);
const config=new ConfigService({storage:{adapter,localAnswersStoreName:'answers',localFormsCatalogStoreName:'catalog'},bff:{apiBaseUrl:'https://example.invalid',consumerAppId:'test',serverManagedCatalog:true}},null);
let online=false,attempts=0;
Object.defineProperty(globalThis,'navigator',{value:{get onLine(){return online}},configurable:true});
globalThis.fetch=async(url,{body})=>{
  attempts++;
  const {answers}=JSON.parse(body);
  assert.equal(answers.length,1);
  return Response.json({items:[{localId:answers[0].localId,storedId:'ack'}]});
};
const catalog=new FormCatalogService(null,config,null,null,console,null);
await catalog.upsertMany([{id:'sample',projectId:'a',title:'sample'}]);
assert.equal((await catalog.getById('sample')).id,'sample');
assert.equal((await catalog.listByProject('a')).length,1);
await catalog.upsertMany([],{projectId:'a'});
assert.equal((await catalog.listByProject('a')).length,0);
console.log('PASS memory: catalog write, read, filter, removal');
const service=new FormAnswersService(config,{getEndpoints:async()=>({submitFormAnswers:'/answers'})},console,{getPublicFormAccessSession:()=>null});
try{
 const permission={responseSubmissionToken:'test',responseSubmissionExpiresAt:new Date(Date.now()+3600000).toISOString(),accessSource:'catalog',publicationVersionId:'v1'};
 await service.submit('test-form',{field:'one'},permission);
 await service.flushPendingAnswers();
 assert.equal(attempts,0);
 const docs=()=>[...stores.values()].flatMap(rows=>[...rows.values()].map(r=>r.value));
 assert.equal(docs().length,1);
 online=true;
 await service.flushPendingAnswers();
 await service.flushPendingAnswers();
 assert.equal(attempts,1);
 assert.match(JSON.stringify(docs()),/"ack"/);
 console.log('PASS memory: conflict, remove, offline queue, reconnect, acknowledgement, no repeat');
}finally{service.ngOnDestroy()}
