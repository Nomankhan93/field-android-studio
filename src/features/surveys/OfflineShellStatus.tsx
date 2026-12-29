import {useEffect,useState} from 'react';
import {Alert} from '../../components/ui/FieldLanceUI';

export function OfflineShellStatus(){
 const [text,setText]=useState(import.meta.env.DEV?'Development mode: offline reload requires a production build/preview on the same origin.':'Checking offline app files…');
 useEffect(()=>{
   if(import.meta.env.DEV)return;
   let live=true;
   const check=async()=>{
     if(!('serviceWorker' in navigator)){setText('Offline reload is unavailable in this browser. Keep the app open.');return}
     const reg=await navigator.serviceWorker.getRegistration('/');
     // "Installed" must mean the precache actually exists (audit C4):
     // an active worker whose cache was evicted cannot load offline.
     let shellCached=false;
     try{
       const keys=await caches.keys();
       for(const key of keys.filter(k=>k.startsWith('fieldlance-field-shell-')||k.startsWith('poem-field-shell-'))){
         const cache=await caches.open(key);
         if(await cache.match('/index.html')){shellCached=true;break}
       }
     }catch{/* Cache Storage unavailable; report not installed */}
     if(!live)return;
     setText(reg?.waiting?'An app update is waiting. Use the update prompt to sync and apply it; unsynced copies stay encrypted on this device.'
       :reg?.active&&shellCached?'Offline app shell installed for app routes. Survey and attendance data must be downloaded separately before leaving connectivity.'
       :reg?.active?'Offline app files were removed by the browser. Stay online and reload once to restore them. Do not clear site data — unsynced copies are stored on this device and would be deleted.'
       :'App files are not installed yet. Stay online and reload once before field use.');
   };
   void check();const timer=window.setInterval(()=>void check(),5000);
   return()=>{live=false;window.clearInterval(timer)};
 },[]);
 return <Alert title="Offline app files">{text}</Alert>;
}
