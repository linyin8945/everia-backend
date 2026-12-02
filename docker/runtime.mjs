import {DatabaseSync} from 'node:sqlite';
import {AsyncLocalStorage} from 'node:async_hooks';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';

export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}
const clone=v=>v===undefined?undefined:structuredClone(v);
class Storage{
 constructor(db,ns,id){this.db=db;this.ns=ns;this.id=id;this.scope=new AsyncLocalStorage()}
 load(){const row=this.db.prepare('SELECT data,due FROM objects WHERE ns=? AND id=?').get(this.ns,this.id);return row?{data:JSON.parse(row.data),due:row.due}:{data:{},due:null}}
 persist(v){this.db.prepare('INSERT INTO objects(ns,id,data,due) VALUES(?,?,?,?) ON CONFLICT(ns,id) DO UPDATE SET data=excluded.data,due=excluded.due').run(this.ns,this.id,JSON.stringify(v.data),v.due)}
 async get(k){return clone((this.scope.getStore()||this.load()).data[k])}
 async put(k,v){const tx=this.scope.getStore(),row=tx||this.load();row.data[k]=clone(v);if(!tx)this.persist(row)}
 async delete(k){const tx=this.scope.getStore(),row=tx||this.load(),had=Object.hasOwn(row.data,k);delete row.data[k];if(!tx)this.persist(row);return had}
 async setAlarm(at){const tx=this.scope.getStore(),row=tx||this.load();row.due=Number(at);if(!tx)this.persist(row)}
 async deleteAlarm(){const tx=this.scope.getStore(),row=tx||this.load();row.due=null;if(!tx)this.persist(row)}
 async transaction(fn){if(this.scope.getStore())return fn();const row=this.load();return this.scope.run(row,async()=>{const result=await fn();this.persist(row);return result})}
}
class Context{
 constructor(storage){this.storage=storage;this.tail=Promise.resolve()}
 blockConcurrencyWhile(fn){const result=this.tail.then(fn);this.tail=result.catch(()=>{});return result}
}
export function createRuntime({path,secret,ChatTasks,PushDevice}){
 mkdirSync(dirname(path),{recursive:true,mode:0o700});
 const db=new DatabaseSync(path);db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS objects(ns TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,due INTEGER,PRIMARY KEY(ns,id)); CREATE INDEX IF NOT EXISTS objects_due ON objects(ns,due);');
 const env={EVERIA_SECRET:secret},instances=new Map(),running=new Map();let timer,stopping=false;
 const get=(ns,id,Class)=>{const key=ns+':'+id;let object=instances.get(key);if(!object){object=new Class(new Context(new Storage(db,ns,id)),env);instances.set(key,object)}return object};
 function namespace(ns,Class){return {idFromName:id=>String(id),get:id=>({fetch:(url,init)=>get(ns,id,Class).fetch(new Request(url,init?.body instanceof ReadableStream?{...init,duplex:'half'}:init))})}}
 env.CHAT_TASKS=namespace('chat',ChatTasks);env.PUSH_DEVICES=namespace('push',PushDevice);
 function tick(){
  if(stopping)return;
  const slots=16-running.size;if(slots<=0)return;
  const due=db.prepare("SELECT id FROM objects WHERE ns='chat' AND due IS NOT NULL AND due<=? ORDER BY due LIMIT 128").all(Date.now());
  for(const {id} of due){
   if(running.size>=16)break;if(running.has(id))continue;
   const obj=get('chat',id,ChatTasks);
   const job=Promise.resolve().then(()=>obj.alarm()).catch(()=>{console.error('background_alarm_failed')}).finally(()=>running.delete(id));
   running.set(id,job);
  }
 }
 return {env,start(){if(!timer){tick();timer=setInterval(tick,500)}},async stop(){stopping=true;clearInterval(timer);for(const obj of instances.values())obj.abort?.abort();await Promise.allSettled(running.values());db.close()}};
}
