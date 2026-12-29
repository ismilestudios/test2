export function summarize(orders,codes,roster,warnings=[]){
 const paid=orders.filter(o=>o.payment_status==='paid'&&!['cancelled','canceled','refunded'].includes(o.status))
 if(orders.some(o=>!o.payment_status))throw Error('Missing payment status. Report withheld.')
 let cents=0, rejected=0
 const issues=new Map()
 for(const o of paid){
  const m=o.amount
  const currency=String(m?.currency??o.currency??'').trim().toUpperCase()
  const raw=m!=null&&typeof m==='object'?m.amount:m
  const value=typeof raw==='number'||typeof raw==='string'?String(raw).trim():''
  const parts=/^(-?)([0-9]+)(?:\.([0-9]{1,2})0*)?$/.exec(value)
  const n=parts?Number(parts[1]+parts[2]+(parts[3]||'').padEnd(2,'0')):NaN
  const reason=!currency?'missing currency':currency!=='USD'?'non-USD or unrecognized currency':raw==null||value===''?'missing amount':!Number.isSafeInteger(n)||!Number.isSafeInteger(cents+n)?'unexpected amount format':null
  if(reason){
   issues.set(reason,(issues.get(reason)||0)+1)
   rejected++
  }else cents+=n
 }
 if(rejected)warnings.push('Sales unavailable. '+rejected+' of '+paid.length+' paid orders need review ('+[...issues].map(([reason,count])=>count+' '+reason).join(', ')+'). Sales and IRM calculations are hidden to avoid an incomplete total. Counts still include these orders.')
 const buyers=new Set()
 let missing=0
 for(const o of paid){
 const ids=[o.subject_data].flat().map(s=>s?.id).filter(Boolean)
 if(!ids.length)missing++
 ids.forEach(id=>buyers.add(String(id)))
 }
 if(missing)warnings.push(missing+' paid orders lack student IDs. Buyer count is incomplete.')
 if(codes?.some(c=>c.logins==null||!Number.isFinite(+c.logins))){warnings.push('Missing login data.');codes=null}
 const fees=paid.flatMap(o=>o.Billable??o.billable??[])
 const feeOK=paid.length&&paid.every(o=>Array.isArray(o.Billable??o.billable))&&fees.length&&fees.every(f=>f.amount!=null&&f.amount!==''&&Number.isFinite(+f.amount))
 if(!feeOK&&paid.length)warnings.push('Check the fee total in Statistics and enter a fee override.')
 const byType=type=>fees.filter(f=>f.type===type).reduce((sum,f)=>sum+Math.round(Number(f.amount)*100),0)/100
 const split=feeOK&&!rejected&&fees.every(f=>['order_commission','payment_fee'].includes(f.type))
 return {processing:split?Math.abs(byType('order_commission')):null,payment:split?Math.abs(byType('payment_fee')):null,sales:rejected?null:cents/100,paid:paid.length,other:orders.length-paid.length,
 students:roster?.length??null,buyers:missing===paid.length&&missing?null:buyers.size,missing,
 codes:codes?.length??null,opened:codes?.filter(c=>+c.logins>0).length??null,logins:codes?.reduce((a,c)=>a+Number(c.logins),0)??null,
 fees:feeOK&&!rejected?fees.reduce((a,f)=>a+Number(f.amount),0):null,warnings}
}
