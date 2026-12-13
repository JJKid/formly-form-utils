'use strict';
// One credential chain per server instance. Never return a catalog token to the browser.
function createCatalogClient({baseUrl,appId,bootstrapToken,renewBeforeMs=60000,transport=fetch,now=Date.now}) {
  const url=new URL(baseUrl);
  if(url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('HTTPS required');
  if(!appId||!bootstrapToken||url.username||url.password)throw Error('Missing or invalid forms configuration');
  const api=url.href.replace(/\/+$/,'')+'/';
  let active,pending;
  async function renew(){
    const credentials=active?{catalogRefreshToken:active.catalogRefreshToken}:{catalogBootstrapToken:bootstrapToken};
    const res=await transport(api+'apps/'+encodeURIComponent(appId)+'/catalog-token/renew',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(credentials),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw Error('Catalog authorization failed: '+res.status);
    const {catalogAccess:next}=await res.json();
    if(next?.consumerAppId!==appId||!next.catalogRefreshToken||!next.catalogAccessToken||
      !(Date.parse(next.catalogAccessTokenExpiresAt)>now())||!(Date.parse(next.catalogRefreshTokenExpiresAt)>now()))throw Error('Invalid catalog response');
    active=next;
  }
  async function request(route,method,body,authorization){
    const target=new URL(route,api);
    if(!target.href.startsWith(api))throw Error('Invalid destination');
    const headers={'content-type':'application/json'};
    if(authorization) headers.authorization=authorization;
    return transport(target,{headers,method,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
  }
  async function catalog(route,method){
    if(!active||Date.parse(active.catalogAccessTokenExpiresAt)-now()<=renewBeforeMs){
      pending??=renew().finally(()=>pending=undefined);
      await pending;
    }
    return request(route,method,method==='POST'?{}:undefined,'Bearer '+active.catalogAccessToken);
  }
  return {
    list:project=>catalog('catalog'+(project?'?projectId='+encodeURIComponent(project):''),'GET'),
    open:id=>catalog('catalog/forms/'+encodeURIComponent(id)+'/open','POST'),
    manifest:()=>request('runtime-manifest','GET'),
    exchange:body=>request('access/exchange','POST',{...body,consumerAppId:appId}),
    definition:(id,auth)=>request('forms/'+encodeURIComponent(id),'GET',undefined,auth),
    submit:(body,auth)=>request('answers','POST',body,auth),
    status:()=>({expiresAt:active?.catalogRefreshTokenExpiresAt,renewSoon:active?.refreshExpiresSoon})
  };
}
// Mount after a JSON parser. Only the public questionnaire operations are forwarded.
function createFormsGateway(options){
  const client=createCatalogClient(options);
  return async function gateway(req,res){
    res.setHeader('Cache-Control','no-store');
    if(req.headers['sec-fetch-site']==='cross-site')return res.sendStatus(403);
    const path=req.path;
    const get=req.method==='GET';
    if(!get && (req.method!=='POST'||!req.is('json')))return res.sendStatus(400);
    const open=path.match(/^\/catalog\/forms\/([a-f0-9]{24})\/open$/i);
    const form=path.match(/^\/forms\/([a-f0-9]{24})$/i);
    try{
      let result;
      if(get && path==='/runtime-manifest')result=await client.manifest();
      else if(get && path==='/catalog')result=await client.list(req.query.projectId);
      else if(!get && open)result=await client.open(open[1]);
      else if(!get && path==='/access/exchange')result=await client.exchange(req.body);
      else if(get && form)result=await client.definition(form[1],req.headers.authorization);
      else if(!get && path==='/answers')result=await client.submit(req.body,req.headers.authorization);
      else return res.sendStatus(404);
      res.status(result.status).json(await result.json());
    }catch{res.sendStatus(502);}
  };
}
module.exports={createCatalogClient,createFormsGateway};
