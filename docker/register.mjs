// Only the self-hosted Node runtime uses this compatibility layer.
import {registerHooks} from 'node:module';
const adapter=new URL('./runtime.mjs',import.meta.url).href;
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier==='cloudflare:workers')return {url:adapter,shortCircuit:true};
 return nextResolve(specifier,context);
}});
