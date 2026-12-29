import {summarize} from './stats.mjs'
let blockedUntil=0, cached, expires=0
export async function photo(x){
 let token=cached
async function request(path,auth){
 if(Date.now()<blockedUntil)throw Error('GotPhoto 429. Wait before resuming.')
 const response=await fetch(auth?'https://auth.getphoto.io/oauth/access_token':'https://api.getphoto.io/v4/'+path,{
 redirect:'error',signal:AbortSignal.timeout(30000),
 ...(auth?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(auth)}:{headers:{Authorization:'Bearer '+token,Accept:'application/json'}})})
 if(response.status===429)blockedUntil=Date.now()+1000*Math.max(60,Number(response.headers.get('retry-after'))||0)
 if(response.status===401)cached=null
 if(!response.ok)throw Error('GotPhoto '+response.status+' on '+(auth?'sign-in':path.split('?')[0])+'. '+({401:'Check credentials or reconnect.',403:'Check account permissions.',429:'Wait before retrying.',400:'GotPhoto rejected the request. No specific reason confirmed.'}[response.status]||'Check API access and retry.'))
 return response
}
async function list(path,params={}){
 const rows=[],seen=new Set()
 for(let page=1;page<=500;page++){
 const r=await request(path+'?'+new URLSearchParams({...params,page,limit:50}))
 const data=await r.json()
 if(!Array.isArray(data))throw Error('Unexpected list format on '+path)
 const total=r.headers.get('x-total-count')
 for(const item of data){
 if(item.id==null||seen.has(String(item.id)))throw Error('Missing or repeated ID on '+path+'. Refresh the report.')
 seen.add(String(item.id));rows.push(item)
 }
 if(total!==null&&rows.length===Number(total))return rows
 if(!data.length){if(total!==null)throw Error('Incomplete results on '+path);return rows}
 }
 throw Error('Page limit reached. Report withheld.')
}

 if(!token||Date.now()>=expires){
 const {client_id,client_secret,username,password}= {client_id:process.env.GPBI_CLIENT_ID,client_secret:process.env.GPBI_CLIENT_SECRET,username:process.env.GPBI_USERNAME,password:process.env.GPBI_PASSWORD}
 if(![client_id,client_secret,username,password].every(v=>typeof v==='string'&&v.length))throw Error('Configure the four GPBI variables in Vercel first.')
 const r=await request('',{client_id,client_secret,username,password,grant_type:'password',scope:'core.jobs.read'})
 token=(await r.json()).access_token

 if(!token)throw Error('GotPhoto sign-in failed.')
 cached=token;expires=Date.now()+600000
 }
 if(x.op==='jobs'){
 const jobs=(await list('jobs',{fields:'id|internal_name|name'})).map(j=>{
 const labels=[...new Set([j.name,j.internal_name].flatMap(v=>typeof v==='string'?[v]:Object.values(v||{})).filter(v=>typeof v==='string'&&v.trim()).map(v=>v.trim()))]
 return {id:j.id,name:labels[0]||'Job '+j.id,labels}
 })

 return jobs
 }
 if(x.op!=='report'||!/^\d+$/.test(String(x.id)))throw Error('Choose a job.')
 const job_id=String(x.id)
 const orders=await list('orders',{job_id,include:'subject_data'})
 const warnings=[]
 async function optional(path,params){
 try{return await list(path,params)}catch(e){if(/429|401/.test(e.message))throw e;warnings.push(path+' unavailable. '+e.message);return null}
 }
 const codes=await optional('passwords',{job_id,fields:'id|logins|job_id|subject_id'})
 const roster=await optional('jobs/'+job_id+'/subjects',{fields:'id'})
 if([...orders,...codes||[]].some(i=>i.job_id!=null&&String(i.job_id)!==job_id))throw Error('Job mismatch. Report withheld.')
 const report=summarize(orders,codes,roster,warnings)
 try{
  const job=await (await request('jobs/'+job_id)).json()
  const n=job.password_count_active
  if(n!=null && /^\d+$/.test(String(n)))report.active=Number(n)
 }catch(e){if(/429|401/.test(e.message))throw e;warnings.push('Active code count unavailable. Enter the Statistics count.')}
 return report
}
