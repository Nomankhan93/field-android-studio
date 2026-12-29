import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const branded=[
  '/manifest.webmanifest',
  '/fieldlance-icon-192.png',
  '/fieldlance-icon-512.png',
  '/apple-touch-icon.png',
  '/fieldlance-wordmark.webp',
];
const manifestPath='dist/.vite/manifest.json';
if(!existsSync(manifestPath))throw new Error('Vite manifest missing. build.manifest must stay enabled for offline-shell dependency selection.');
const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
const selected=new Set();

function addManifestEntry(key){
  if(!manifest[key])throw new Error(`Required offline manifest entry missing: ${key}`);
  const seen=new Set();
  function visit(entryKey){
    if(seen.has(entryKey))return;
    seen.add(entryKey);
    const entry=manifest[entryKey];
    if(!entry)return;
    if(entry.file)selected.add('/'+entry.file);
    for(const css of entry.css||[])selected.add('/'+css);
    for(const asset of entry.assets||[])selected.add('/'+asset);
    for(const dependency of entry.imports||[])visit(dependency);
  }
  visit(key);
}

// Core app dependencies are needed for offline navigation. The downloaded field workspace
// is the only dynamic route explicitly precached; role/admin/reporting chunks remain on-demand.
function findManifestEntryBySource(source, { entry = false } = {}) {
  const match = Object.entries(manifest).find(([key, value]) => {
    const sourceMatches = key === source || value?.src === source;
    return sourceMatches && (!entry || value?.isEntry === true);
  });

  return match?.[0] ?? null;
}

const appEntry =
  findManifestEntryBySource('index.html', { entry: true }) ??
  Object.entries(manifest).find(([, value]) => value?.isEntry === true)?.[0];

if (!appEntry) {
  throw new Error('Required application entry missing from Vite manifest.');
}

const offlineFieldEntry = findManifestEntryBySource(
  'src/features/surveys/OfflineFieldWorkspace.tsx'
);

if (!offlineFieldEntry) {
  throw new Error(
    'Required offline manifest entry missing: src/features/surveys/OfflineFieldWorkspace.tsx'
  );
}

addManifestEntry(appEntry);
addManifestEntry(offlineFieldEntry);

const assets=['/','/index.html',...branded,...selected];
for(const asset of assets){
  const file='dist'+(asset==='/'?'/index.html':asset);
  if(!existsSync(file))throw new Error(`Offline-shell asset missing: ${asset}`);
}
const digest=createHash('sha256');
for(const asset of assets)digest.update(asset).update(readFileSync('dist'+(asset==='/'?'/index.html':asset)));
const hash=digest.digest('hex').slice(0,12);
const name='fieldlance-field-shell-'+hash;
writeFileSync('dist/field-sw.js',`const CACHE=${JSON.stringify(name)},ASSETS=${JSON.stringify(assets)};
// Recovery page for a navigation whose precache was evicted while the
// network is also unreachable. It must never tell the user to clear
// site data: the encrypted field queue lives in IndexedDB on this
// origin and clearing site data would destroy unsynced copies.
const RECOVERY='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FieldLance — reconnect to recover</title></head><body style="font-family:system-ui,sans-serif;margin:2rem;line-height:1.5"><h1>FieldLance needs a connection to finish loading</h1><p>The offline app files on this device were removed by the browser, and the network could not be reached. Your unsynced field copies are still stored encrypted on this device.</p><p><strong>Do not clear site data or browser storage</strong> — that would delete unsynced copies. Reconnect to the internet, then reload; FieldLance will restore its offline files automatically and your queue will be preserved.</p><button onclick="location.reload()" style="font-size:1rem;padding:.6rem 1.2rem">Reload</button></body></html>';
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS))));
// Do not skipWaiting on install: existing field sessions keep their
// current application version until the update prompt reaches a sync
// safe point and explicitly requests activation below.
self.addEventListener('message',event=>{if(event.data&&event.data.type==='SKIP_WAITING')self.skipWaiting();});
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>(k.startsWith('fieldlance-field-shell-')||k.startsWith('poem-field-shell-'))&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{const u=new URL(event.request.url);if(event.request.method!=='GET'||u.origin!==self.location.origin)return;
// Only the public static shell plus the offline field route is precached. Auth callbacks and API/storage URLs bypass this worker.
const appNavigation=(u.pathname==='/'||u.pathname==='/app'||u.pathname.startsWith('/app/'))&&!['code','token','token_hash','access_token','refresh_token','error','certificate'].some(k=>u.searchParams.has(k));
if(event.request.mode==='navigate'&&appNavigation){event.respondWith((async()=>{const cache=await caches.open(CACHE);const hit=await cache.match('/index.html');if(hit)return hit;
// Cache-miss self-heal (offline audit C1): an evicted precache must
// never blank the app while online. Fetch the shell from the network
// and repopulate the cache so the next offline load works again.
try{const fresh=await fetch('/index.html');if(fresh&&fresh.ok){try{await cache.put('/index.html',fresh.clone());}catch(e){}}return fresh;}catch(e){return new Response(RECOVERY,{status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});}})());return;}
if(ASSETS.includes(u.pathname)&&!u.search)event.respondWith(caches.open(CACHE).then(async c=>{const hit=await c.match(u.pathname);if(hit)return hit;const fresh=await fetch(event.request);if(fresh&&fresh.ok){try{await c.put(u.pathname,fresh.clone());}catch(e){}}return fresh;}));
});
`);
console.log('Built FieldLance offline shell with '+assets.length+' critical assets. Lazy role/admin chunks remain on-demand. No API/auth/file responses cached.');
