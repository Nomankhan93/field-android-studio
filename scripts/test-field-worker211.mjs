import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';
const handlers={},deleted=[],cached=[];
let cacheHit=true;const puts=[];const cache={addAll:async paths=>cached.push(...paths),match:async path=>cacheHit?{cached:path}:undefined,put:async(path,res)=>puts.push(path)};
const self={location:{origin:'https://poem.example.test'},addEventListener:(name,fn)=>handlers[name]=fn,clients:{claim:async()=>{}}};
let fetchImpl=async()=>({network:true,ok:true,clone(){return this}});const self2=self;self2.skipWaiting=async()=>{self2.skipped=true};vm.runInNewContext(readFileSync('dist/field-sw.js','utf8'),{self,URL,Promise,Response,caches:{open:async()=>cache,keys:async()=>['unrelated-app','fieldlance-field-shell-old'],delete:async key=>deleted.push(key)},fetch:(...a)=>fetchImpl(...a)});
let work;handlers.install({waitUntil:p=>work=p});await work;
assert(cached.includes('/index.html'));
for(const path of cached)if(path!=='/')assert(existsSync('dist'+path),path);
assert(cached.every(p=>p==='/'||p==='/index.html'||p==='/manifest.webmanifest'||p==='/fieldlance-icon-192.png'||p==='/fieldlance-icon-512.png'||p==='/apple-touch-icon.png'||p==='/fieldlance-wordmark.webp'||p.startsWith('/assets/')));
console.log('PASS offline shell precaches only existing static build assets');
for(const [url,method,mode] of [['https://poem.example.test/api/private','GET','cors'],['https://db.example.test/rest/v1/persons','GET','cors'],['https://poem.example.test/','POST','navigate'],['https://poem.example.test/reset?token=secret','GET','navigate'],['https://poem.example.test/app?code=secret','GET','navigate'],['https://poem.example.test/app/api-lookalike','POST','navigate']]){
 let intercepted=false;handlers.fetch({request:{url,method,mode},respondWith(){intercepted=true}});assert.equal(intercepted,false,url);
}
let response;handlers.fetch({request:{url:'https://poem.example.test/',method:'GET',mode:'navigate'},respondWith:p=>response=p});assert.equal((await response).cached,'/index.html');
for(const route of ['/app/field/attendance','/app/work/assignments/one/attendance','/app/field/%25','/app/field?tab=download']){handlers.fetch({request:{url:'https://poem.example.test'+route,method:'GET',mode:'navigate'},respondWith:p=>response=p});assert.equal((await response).cached,'/index.html');}
console.log('PASS root and app offline navigation reuse only static shell; API/auth/foreign requests bypass cache');
// Cache-miss self-heal: evicted precache + online -> network shell, cache repopulated, never blank.
cacheHit=false;fetchImpl=async url=>({network:url,ok:true,clone(){return this}});
handlers.fetch({request:{url:'https://poem.example.test/app/field',method:'GET',mode:'navigate'},respondWith:p=>response=p});
assert.equal((await response).network,'/index.html');assert.ok(puts.includes('/index.html'));
console.log('PASS cache-miss navigation falls back to network and repopulates the shell cache');
// Cache-miss + offline -> recovery page that preserves the queue (no clear-site-data instruction).
fetchImpl=async()=>{throw new Error('offline')};
handlers.fetch({request:{url:'https://poem.example.test/app/field',method:'GET',mode:'navigate'},respondWith:p=>response=p});
const recovery=await response;assert.equal(recovery.status,503);
const recoveryText=await recovery.text();
assert.match(recoveryText,/Do not clear site data/);assert.match(recoveryText,/unsynced field copies are still stored encrypted/);
assert.doesNotMatch(recoveryText,/clear (your )?(site data|browser storage) (to|and) (fix|reload|continue)/i);
console.log('PASS cache-miss offline navigation serves queue-preserving recovery page, never blank');
// Asset cache-miss also self-heals from network.
fetchImpl=async req=>({network:req.url,ok:true,clone(){return this}});
const assetPath=cached.find(p=>p.startsWith('/assets/'));
handlers.fetch({request:{url:'https://poem.example.test'+assetPath,method:'GET',mode:'cors'},respondWith:p=>response=p});
assert.match((await response).network,/\/assets\//);assert.ok(puts.includes(assetPath));
console.log('PASS asset cache-miss falls back to network and repopulates cache');
// Update activation only on explicit SKIP_WAITING message.
assert.ok(handlers.message,'message handler registered');
handlers.message({data:{type:'SKIP_WAITING'}});assert.equal(self.skipped,true);
console.log('PASS waiting worker activates only on explicit SKIP_WAITING from the update prompt');
handlers.activate({waitUntil:p=>work=p});await work;assert.deepEqual(deleted,['fieldlance-field-shell-old']);
console.log('PASS worker activation leaves unrelated app caches intact');
