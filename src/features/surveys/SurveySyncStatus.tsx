import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,ReasonDialog,StatusBadge} from '../../components/ui/FieldLanceUI';
import {
  attentionSurveyCopies,inspectAttentionSurvey,exportAttentionSurvey,recoverAttentionSurvey,retryAttentionSurvey,discardAttentionSurvey,
  surveyQueueSummary,
  syncSurveyQueue,
  type SurveyQueueSummary,
} from './offlineSurveyStore';
import {deviceInventory} from './fieldDeviceLifecycle';
import {deriveSyncLabel} from './syncStatusLabel';
import styles from './SurveySyncStatus.module.css';
import {friendlyError} from "../../lib/observability";

type DeviceCounts={drafts:number;attendance:number;attachments:number};

export function SurveySyncStatus({userId}:{userId:string}){
  // Null until the first successful refresh: the label must not claim
  // "Synced" before the queue and device copies have actually been read.
  const [summary,setSummary]=useState<SurveyQueueSummary|null>(null),[device,setDevice]=useState<DeviceCounts|null>(null),[online,setOnline]=useState(navigator.onLine),[syncing,setSyncing]=useState(false),[error,setError]=useState('');
  const [copies,setCopies]=useState<Awaited<ReturnType<typeof attentionSurveyCopies>>>([]),[preview,setPreview]=useState<Record<string,string>>({}),[notice,setNotice]=useState(''),[discardId,setDiscardId]=useState<string|null>(null);
  const syncingRef=useRef(false);

  const refresh=useCallback(async()=>{
    try{
      const [nextSummary,nextCopies,inventory]=await Promise.all([
        surveyQueueSummary(userId),
        attentionSurveyCopies(userId),
        deviceInventory(userId),
      ]);
      setSummary(nextSummary);setCopies(nextCopies);
      setDevice({drafts:inventory.unsynced.drafts,attendance:inventory.unsynced.attendance,attachments:inventory.unsynced.attachments});
      setError('');
    }
    catch(e){setError(friendlyError(e));}
  },[userId]);

  const sync=useCallback(async(force=false)=>{
    if(!navigator.onLine||syncingRef.current)return;
    syncingRef.current=true;setSyncing(true);
    try{setSummary(await syncSurveyQueue(userId,force));await refresh();}
    catch(e){setError(friendlyError(e));}
    finally{syncingRef.current=false;setSyncing(false);}
  },[userId,refresh]);

  useEffect(()=>{
    setSummary(null);setDevice(null);setCopies([]);setPreview({});setNotice('');setDiscardId(null);setError('');void refresh();
    const queue=()=>{void refresh();if(navigator.onLine)void sync();}; // enqueue triggers a sync pass; syncingRef dedupes
    const onOnline=()=>{setOnline(true);void sync();};
    const onOffline=()=>setOnline(false);
    const onVisible=()=>{if(document.visibilityState==='visible'&&navigator.onLine)void sync();};
    window.addEventListener('poem:survey-queue-change',queue);window.addEventListener('online',onOnline);window.addEventListener('offline',onOffline);document.addEventListener('visibilitychange',onVisible);
    // No background ticking in a hidden tab; sync resumes on visibility.
    const timer=window.setInterval(()=>{if(navigator.onLine&&document.visibilityState==='visible')void sync();},30000);
    if(navigator.onLine)void sync();
    return()=>{window.removeEventListener('poem:survey-queue-change',queue);window.removeEventListener('online',onOnline);window.removeEventListener('offline',onOffline);document.removeEventListener('visibilitychange',onVisible);window.clearInterval(timer);};
  },[refresh,sync]);

  const label=deriveSyncLabel({
    online,syncing,error,now:Date.now(),
    loaded:Boolean(summary&&device),
    counts:{
      pending:summary?.pending??0,attention:summary?.attention??0,total:summary?.total??0,
      waiting:summary?.waiting??0,backoffUntil:summary?.backoffUntil??null,
      drafts:device?.drafts??0,attendance:device?.attendance??0,attachments:device?.attachments??0,
    },
  });

  return <>
    <details className={`${styles.surveySync} ${styles.syncPanel}`}>
      <summary aria-label={label.full}><span className={styles.syncFull}>{label.full}</span><span className={styles.syncCompact} aria-hidden="true">{label.compact}</span></summary>
      <div className={styles.syncBody}>
        <div className={styles.syncHeading}><div><strong>{online?'Field sync':'Working offline'}</strong><p>{summary?`${summary.pending} queued · ${summary.attention} need attention`:'Checking device copies…'}{device?` · ${device.drafts} drafts · ${device.attendance} attendance · ${device.attachments} attachments on device`:''}. Survey payloads in the device queue are encrypted.</p></div><div className={styles.syncActions}><StatusBadge tone={label.tone}>{label.badge}</StatusBadge><Button type="button" disabled={!online||syncing||!summary?.pending} onClick={()=>void sync(true)}>{syncing?'Syncing…':'Sync now'}</Button></div></div>
        {error&&<Alert tone="danger" title="Survey sync needs attention">{error}</Alert>}
        {notice&&<Alert tone="success" title="Recovery copy prepared">{notice}</Alert>}
        <div className={styles.copyList}>{copies.map(copy=><article key={copy.id} className={styles.copyCard}>
          <div className={styles.copyHeading}><div><strong>Project {copy.projectId}</strong><p>{copy.responseId?`Response ${copy.responseId}`:'New survey'} · {new Date(copy.createdAt).toLocaleString()}</p></div><StatusBadge tone="danger">Needs attention</StatusBadge></div>
          <p>{friendlyError(copy.error)}</p><p>Automatic attempts: {copy.attempts}. This copy no longer blocks other queued surveys.</p>
          {copy.recoveredAt&&<Alert tone="info" title="Recovered for editing">Review the saved draft; original retry is disabled.</Alert>}
          <div className={styles.copyActions}><Button type="button" disabled={syncing} onClick={()=>{void inspectAttentionSurvey(userId,copy.id).then(args=>setPreview(p=>({...p,[copy.id]:JSON.stringify(args,null,2)}))).catch(e=>setError(friendlyError(e)));}}>View saved answers</Button>{copy.failureKind!=='consent_withdrawn'&&<Button type="button" disabled={syncing||Boolean(copy.recoveredAt)} onClick={()=>{void retryAttentionSurvey(userId,copy.id).then(refresh).catch(e=>setError(friendlyError(e)));}}>Retry original request</Button>}{(copy.failureKind==='rejected'||copy.failureKind==='consent_withdrawn')&&!copy.recoveredAt&&<Button type="button" disabled={syncing} onClick={()=>{void recoverAttentionSurvey(userId,copy.id).then(result=>setNotice(`Recovery draft saved. Close any open survey form, then open project ${result.projectId} and ${result.responseId?`response ${result.responseId}`:'Start survey'}. Review the recovered answers against the current record before saving. The failed copy remains here.`)).then(refresh).catch(e=>setError(friendlyError(e)));}}>Recover for editing</Button>}<Button type="button" disabled={syncing} onClick={()=>{void exportAttentionSurvey(userId,copy.id).then(text=>{const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download=`fieldlance-failed-survey-${copy.id.split(':').pop()}.json`;link.click();URL.revokeObjectURL(url);}).catch(e=>setError(friendlyError(e)));}}>Export copy (JSON)</Button><Button type="button" variant="danger" disabled={syncing} onClick={()=>setDiscardId(copy.id)}>Discard this copy</Button></div>
          {preview[copy.id]&&<pre className={styles.preview}>{preview[copy.id]}</pre>}
        </article>)}</div>
        <p className={styles.invariant}>Failed copies stop retrying automatically — permanent failures at once, others after bounded attempts — and never block other queued surveys. Retry after fixing the cause reuses the original request ID. Pending saves retain their original request ID. Only confirmed rejections and withdrawn-consent saves can be recovered for editing; a withdrawn-consent recovery starts un-agreed so fresh consent must be obtained before saving again. Recovery never overwrites an existing draft.</p>
      </div>
    </details>
    <ReasonDialog open={Boolean(discardId)} title="Discard failed device copy?" description="Permanently discard this failed encrypted device copy only after checking that its answers have been recovered, exported, or are no longer needed. The audit note is kept on this device with the failure details (not the answers)." reasonLabel="Audit note (required)" confirmLabel="Discard device copy" danger busy={syncing} minReasonLength={3} onCancel={()=>setDiscardId(null)} onConfirm={async(note)=>{const id=discardId;if(!id)return;try{await discardAttentionSurvey(userId,id,note);setDiscardId(null);setPreview(p=>{const next={...p};delete next[id];return next;});await refresh();}catch(e){setError(friendlyError(e));}}}/>
  </>;
}
