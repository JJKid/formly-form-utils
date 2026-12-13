export interface GatewayOptions {
  baseUrl:string; appId:string; bootstrapToken:string;
  renewBeforeMs?:number; transport?:typeof fetch; now?:()=>number;
}
export function createFormsGateway(options:GatewayOptions):(req:any,res:any)=>Promise<void>;
export function createCatalogClient(options:GatewayOptions):{
  list(project?:string):Promise<Response>; open(id:string):Promise<Response>;
  manifest():Promise<Response>; exchange(body:object):Promise<Response>;
  definition(id:string,authorization:string):Promise<Response>;
  submit(body:object,authorization:string):Promise<Response>;
  status():{expiresAt?:string;renewSoon?:boolean};
};
