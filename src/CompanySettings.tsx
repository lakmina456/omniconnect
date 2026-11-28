import {workspaceDetailsSchema} from './company-schema';
import {useEffect,useState} from 'react';
import {supabase} from './supabase';
import {useApp} from './state';
type Details={name:string;supportEmail:string;website:string;description:string};
const empty:Details={name:'',supportEmail:'',website:'',description:''};
export function CompanySettings(){
  const a=useApp(),[details,setDetails]=useState<Details>(empty),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    if(a.demo){setDetails({name:'Studio North',supportEmail:'hello@example.test',website:'',description:'Synthetic demo company'});return;}
    if(!supabase||!a.workspaceId)return;let active=true;
    supabase.from('workspaces').select('name,details').eq('id',a.workspaceId).single().then(({data,error})=>{if(!active)return;if(error){setError(error.message);return;}if(data)setDetails({...empty,...data.details,name:data.name});});return()=>{active=false;};
  },[a.workspaceId,a.demo]);
  const editable=a.role==='admin';
  return <section className="company-settings"><h2>Company details</h2><p>Manage your company information here. Social channels are authorized separately in Connected Accounts.</p><form onSubmit={async e=>{e.preventDefault();setError('');setBusy(true);try{if(a.demo)a.setToast('Company details updated in this preview only.');else{workspaceDetailsSchema.parse({...details,workspaceId:a.workspaceId});await a.action('updateWorkspace',details);a.setToast('Company details saved.');}}catch(e){setError(e instanceof Error?e.message:'Save failed.');}finally{setBusy(false);}}}>
    <label>Company / workspace name<input required minLength={2} maxLength={80} value={details.name} disabled={!editable} onChange={e=>setDetails({...details,name:e.target.value})}/></label>
    <label>Support email<input type="email" maxLength={254} value={details.supportEmail} disabled={!editable} onChange={e=>setDetails({...details,supportEmail:e.target.value})}/></label>
    <label>Company website<input type="url" placeholder="https://example.com" value={details.website} disabled={!editable} onChange={e=>setDetails({...details,website:e.target.value})}/></label>
    <label>About your company<textarea rows={3} maxLength={1000} value={details.description} disabled={!editable} onChange={e=>setDetails({...details,description:e.target.value})}/></label>
    {error&&<p className="error" role="alert">{error}</p>}
    <button className="primary" disabled={busy||!editable}>{busy?'Saving…':a.demo?'Save demo details':'Save company details'}</button>
  </form></section>;
}
