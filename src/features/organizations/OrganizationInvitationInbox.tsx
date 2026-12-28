// Extracted from OrganizationSettings so the always-available invitation
// inbox does not drag the full Organization Settings chunk (documents,
// quarantine, verification) into every workspace session.
import {useEffect,useState} from 'react';
import {db,rpc} from '../../lib/supabase/client';
import type {Database} from '../../lib/supabase/database.types';
import {friendlyError} from "../../lib/observability";

type Invite=Database['public']['Tables']['organization_invitations']['Row'];

export function OrganizationInvitationInbox({userId,onChanged}:{userId:string;onChanged:()=>void}){
 const [rows,setRows]=useState<Array<Invite&{organization_name?:string}>>([]),[error,setError]=useState(''),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false);
 useEffect(()=>{let live=true;db!.from('organization_invitations').select('*').eq('user_id',userId).eq('status','pending').order('created_at',{ascending:false}).then(r=>{if(!live)return;if(r.error)setError(friendlyError(r.error));else setRows(r.data||[])});return()=>{live=false}},[userId,revision]);
 async function respond(i:Invite,decision:string){setBusy(true);setError('');try{await rpc('respond_organization_invitation',{p_id:i.id,p_decision:decision,p_version:i.version});setRevision(n=>n+1);onChanged()}catch(e){setError(friendlyError(e))}finally{setBusy(false)}}
 if(!rows.length&&!error)return null;
 return <section className="panel detail"><h2>Organization membership invitations</h2>{error&&<p role="alert">{error}</p>}{rows.map(i=><article key={i.id} className="document-row"><p>{i.organization_name} · Organization membership · {i.role==='ngo_admin'?'Organization Admin':'Member'} · Expires {new Date(i.expires_at).toLocaleDateString()}</p><details><summary>Organization reference</summary>{i.organization_id}</details><button disabled={busy||new Date(i.expires_at)<=new Date()} onClick={()=>void respond(i,'accepted')}>Accept membership</button><button disabled={busy||new Date(i.expires_at)<=new Date()} onClick={()=>void respond(i,'declined')}>Decline</button></article>)}</section>;
}
