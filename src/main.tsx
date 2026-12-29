import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { AppErrorBoundary } from "./components/system/AppErrorBoundary";
import { installGlobalDiagnostics, reportDiagnostic } from "./lib/observability";
import "./styles/tokens.css";
import "./style.css";
import "./styles/design-system.css";
import "./styles/fieldlance-2420.css";

installGlobalDiagnostics();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
);

// Built static assets only; authenticated API responses never enter Cache Storage.
if(import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Reload exactly once when an update the user (or the forced-update
  // safe point) applied takes control. The encrypted IndexedDB queue
  // is untouched by a worker swap and reload.
  let reloading=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(reloading||sessionStorage.getItem('fieldlance-sw-update-applied')!=='yes')return;
    reloading=true;sessionStorage.removeItem('fieldlance-sw-update-applied');
    window.location.reload();
  });
  window.addEventListener('load',()=>{
    void navigator.serviceWorker.register('/field-sw.js').then(reg=>{
      const announce=()=>window.dispatchEvent(new Event('poem:field-update'));
      if(reg.waiting&&navigator.serviceWorker.controller)announce();
      reg.addEventListener('updatefound',()=>{
        const worker=reg.installing;
        worker?.addEventListener('statechange',()=>{
          if(worker.state==='installed'&&navigator.serviceWorker.controller)announce();
          if(worker.state==='redundant')reportDiagnostic('service_worker',new Error('Service worker installation became redundant'),{operation:'install',phase:'redundant',online:navigator.onLine});
        });
      });
      // Periodic + opportunistic update checks so field devices do
      // not run a stale shell against new APIs indefinitely (C2).
      const check=()=>{if(navigator.onLine)void reg.update().catch(error=>reportDiagnostic('service_worker',error,{operation:'update_check',online:navigator.onLine}));};
      window.setInterval(check,30*60*1000);
      window.addEventListener('online',check);
      document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')check();});
    }).catch(error=>{
      reportDiagnostic('service_worker',error,{operation:'register',online:navigator.onLine});
      window.dispatchEvent(new Event('poem:field-cache-failed'));
    });
  });
}
