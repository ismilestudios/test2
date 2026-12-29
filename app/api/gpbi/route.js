import { createClient } from '../../../lib/supabase/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { photo } from './photo.mjs';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const headers = { 'Cache-Control':'private, no-store', 'X-Frame-Options':'SAMEORIGIN', 'X-Content-Type-Options':'nosniff' };
const reply = (body,status=200) => Response.json(body,{status,headers});
async function admin() {
  const db = createClient();
  if (!db) return null;
  const auth = await db.auth.getUser();
  if (auth.error || !auth.data.user) return null;
  const {data,error} = await db.rpc('scheduler_is_admin');
  return !error && data === true ? db : null;
}
export async function GET() {
  if (!(await admin())) return new Response('Approved Scheduler Admin access required.',{status:403,headers});
  const html = await readFile(path.join(process.cwd(),'app/api/gpbi/workspace.html'),'utf8');
  return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"}});
}
export async function POST(req) {
  if (req.headers.get('x-gpbi') !== '1' || !req.headers.get('content-type')?.startsWith('application/json')) return reply({},403);
  const db = await admin();
  if (!db) return reply({error:'Approved Admin session required. Reopen Scheduler.'},403);
  const x = await req.json().catch(()=>null);
  if (x?.op==='login') {
    const {data,error}=await db.from('gpbi_workspace').select('revision,snapshot,updated_at').maybeSingle();
    if(error)return reply({error:'Cannot read GPBI. Check the v2.22 migration.'},503);
    return reply({revision:data?.revision??null,cache:data?.snapshot??null});
  }
  if (x?.op==='save') {
    const s=x.data;
    if(s?.version!==3 || s.sample!==false || !Array.isArray(s.rows) || !s.cfg ||
       s.rows.some(r=>!/^\d+$/.test(r?.id)||typeof r.name!=='string'||!r.edit) ||
       new Set(s.rows.map(r=>String(r.id))).size!==s.rows.length) return reply({error:'Invalid session.'},400);
    const {data,error}=await db.rpc('gpbi_save',{expected:x.revision,payload:s,importing:x.importing===true});
    if(error)return reply({error:error.code==='PT409'?'Another Admin saved changes. Export a backup and reopen GPBI.':'Save failed. Check your connection and migration.'},409);
    return reply({revision:data});
  }
  if(x?.op==='jobs'||(x?.op==='report'&&/^\d+$/.test(x.id))){
    try { return reply(await photo(x)); }
    catch(e){return reply({error:/^(GotPhoto |Configure the four|Job mismatch|Page limit|Missing or repeated|Unexpected list)/.test(e.message)?e.message:'GotPhoto request failed. Retry this job.'},502);}
  }
  return reply({},400);
}
