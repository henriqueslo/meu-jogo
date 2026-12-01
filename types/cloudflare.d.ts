/* Só o que o projeto usa dos tipos da Cloudflare: o suficiente para a checagem de tipos (tsc --noEmit) entender o Worker. */
declare module "cloudflare:workers" {
  export class DurableObject {
    ctx: any;
    env: any;
    constructor(ctx: any, env: any);
  }
}
declare const WebSocketPair: new () => { 0: any; 1: any };
interface ResponseInit { webSocket?: any }
interface CacheStorage { default: Cache }
