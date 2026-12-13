const test = require('node:test');
const assert = require('node:assert/strict');
const {createCatalogClient,createFormsGateway} = require('./index.cjs');

test('a concurrent list and open share a renewable authorization',async()=>{
  let now=0;
  const issued=[], calls=[];
  const transport=async(url,options)=>{
    if(String(url).endsWith('/renew')){
      issued.push(JSON.parse(options.body));
      const n=issued.length;
      return Response.json({catalogAccess:{consumerAppId:'example',catalogAccessToken:'a'+n,
        catalogAccessTokenExpiresAt:new Date(now+120000).toISOString(),catalogRefreshToken:'r'+n,
        catalogRefreshTokenExpiresAt:new Date(900000).toISOString()}});
    }
    calls.push(options.headers.authorization);
    return Response.json({});
  };
  const c=createCatalogClient({appId:'example',baseUrl:'https://example.invalid/public/',bootstrapToken:'initial',now:()=>now,transport});
  await Promise.all([c.list(),c.open('a')]);await c.list();
  now=61000;
  await Promise.all([c.open('b'),c.list()]);
  assert.deepEqual(issued,[{catalogBootstrapToken:'initial'},{catalogRefreshToken:'r1'}]);
  assert.deepEqual(calls,['Bearer a1','Bearer a1','Bearer a1','Bearer a2','Bearer a2']);
});
test('no browser route to issue catalog credentials',async()=>{
  const gateway=createFormsGateway({appId:'example',baseUrl:'https://example.invalid/',bootstrapToken:'secret',transport:()=>assert.fail()});
  let result;
  await gateway({path:'/apps/example/catalog-token/renew',method:'POST',headers:{},is:()=>true},
    {setHeader(){},sendStatus(n){result=n}});
  assert.equal(result,404);
});
