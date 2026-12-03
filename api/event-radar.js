// Read-only watchlist event summaries from fixed public exchange OpenAPI datasets.
const TWSE = 'https://openapi.twse.com.tw/v1/opendata/';
const TPEX = 'https://www.tpex.org.tw/openapi/v1/';
const SOURCES = [
  { id:'twse-notices', title:'上市重大訊息', exchange:'證交所', url:TWSE+'t187ap04_L', category:'notice' },
  { id:'tpex-notices', title:'上櫃重大訊息', exchange:'櫃買中心', url:TPEX+'mopsfin_t187ap04_O', category:'notice' },
  { id:'twse-revenue', title:'上市月營收', exchange:'證交所', url:TWSE+'t187ap05_L', category:'revenue' },
  { id:'tpex-revenue', title:'上櫃月營收', exchange:'櫃買中心', url:TPEX+'mopsfin_t187ap05_O', category:'revenue' },
];
const TTL = 180_000;
const MAX_STALE = 6 * 60 * 60 * 1000;
const CODE_RE = /^[0-9]{4,6}[A-Z]?$/;
const caches = new Map();
const pending = new Map();
const retryAfter = new Map();

function normalizedDate(value, monthOnly=false) {
  const digits = String(value ?? '').replace(/[^0-9]/g, '');
  if (!(monthOnly ? /^[0-9]{5,6}$/ : /^[0-9]{7,8}$/).test(digits)) return '';
  const width = digits.length - (monthOnly ? 2 : 4);
  const year = Number(digits.slice(0,width)) + (width===3 ? 1911 : 0);
  const mo = Number(digits.slice(width,width+2));
  const day = monthOnly ? 1 : Number(digits.slice(-2));
  const d = new Date(Date.UTC(year, mo-1, day));
  if (year < 1912 || d.getUTCFullYear()!==year || d.getUTCMonth()!==mo-1 || d.getUTCDate()!==day) return '';
  const iso = d.toISOString().slice(0,10);
  return monthOnly ? iso.slice(0,7) : iso;
}
const clean = (value, limit=360) => String(value ?? '').replace(/\s+/g,' ').trim().slice(0,limit);
function number(value) {
  const s = String(value ?? '').trim().replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function normalizeRow(row, src) {
  const code = clean(row['公司代號'] ?? row.SecuritiesCompanyCode, 12).toUpperCase();
  if (!CODE_RE.test(code)) return null;
  const name = clean(row['公司名稱'] ?? row.CompanyName, 80);
  const tableDate = normalizedDate(row['出表日期'] ?? row.Date);
  const base = {code, name, source:src.exchange+' OpenAPI', sourceUrl:src.url, sourceId:src.id};
  if (src.category === 'revenue') {
    const period = normalizedDate(row['資料年月'], true);
    const amount = number(row['營業收入-當月營收']);
    if (!period || amount === null) return null;
    return {...base, type:'月營收', title:'月營收 '+period, date:tableDate || null, period,
      amount, previousYear: number(row['營業收入-去年當月營收']), yoy: number(row['營業收入-去年同月增減(%)'])};
  }
  const title = clean(row['主旨'] ?? row['主旨 ']);
  const date = normalizedDate(row['發言日期']);
  if (!title || !date) return null;
  const type = /法說|法人說明會/.test(title) ? '法說公告' : '重大訊息';
  const reportTime = String(row['發言時間'] ?? '').trim();
  const rawTime = /^\d{1,6}$/.test(reportTime) ? reportTime.padStart(6,'0') : '';
  const time = /^([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(rawTime) ? rawTime.replace(/^(..)(..)(..)$/, '$1:$2:$3') : null;
  // Do not infer a meeting date from a filing date or an unspecified fact date.
  const meetingMatch = type==='法說公告' ? String(row['說明'] ?? '').match(/(?:召開)?法人說明會(?:之|的)?日期[：:\s]*([0-9]{2,4}[\/-][0-9]{1,2}[\/-][0-9]{1,2}|[0-9]{7,8})/) : null;
  let scheduled = null;
  if (meetingMatch) {
    const raw = meetingMatch[1].replace(/[/-](\d)(?=\D|$)/g,'/0$1');
    scheduled = normalizedDate(raw) || null;
  }
  return {...base, type, title, date, time, scheduled};
}

async function sourceData(src) {
  const prior = caches.get(src.id);
  const now = Date.now();
  if (prior && now-prior.ts < TTL) return {...prior, status:'ok'};
  const backoffResult = () => prior && now-prior.ts < MAX_STALE ? {...prior, status:'cached'} : {events:[], ts:null, status:'unavailable'};
  if (pending.has(src.id)) return pending.get(src.id);
  if (retryAfter.get(src.id)>now) return backoffResult();
  const operation = (async () => {
    try {
      const res = await fetch(src.url, {headers:{Accept:'application/json'}, signal:AbortSignal.timeout(src.exchange === '櫃買中心' ? 13_500 : 5_500), redirect:'error'});
      if (!res.ok) throw new Error('upstream unavailable');
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error('invalid upstream shape');
      const events = data.flatMap((row) => row && typeof row === 'object' ? [normalizeRow(row,src)].filter(Boolean) : []);
      if ((data.length && !events.length) || (!data.length && src.category === 'revenue')) throw new Error('unexpected upstream schema');
      const current = { events, ts:Date.now(), status:'ok' };
      caches.set(src.id,current);
      retryAfter.delete(src.id);
      return current;
    } catch {
      retryAfter.set(src.id,Date.now()+30_000);
      return backoffResult();
    }
  })();
  pending.set(src.id,operation);
  try { return await operation; }
  finally { pending.delete(src.id); }
}

async function handler(req,res) {
  res.setHeader('Cache-Control','private, no-store');
  if (req.method!=='GET') {
    res.setHeader('Allow','GET');
    return res.status(405).json({error:'METHOD_NOT_ALLOWED'});
  }
  const raw = req.query?.codes;
  const requested = typeof raw==='string' && raw.length<=320 ? raw.split(',').map(c=>c.trim().toUpperCase()) : [];
  if (!requested.length || requested.length>40 || requested.some(code=>!CODE_RE.test(code))) return res.status(400).json({error:'INVALID_CODES'});
  const wanted = new Set(requested), seen=new Set();
  const bundles = await Promise.all(SOURCES.map(sourceData));
  const events = bundles.flatMap(b=>b.events).filter(e=>{
    if (!wanted.has(e.code)) return false;
    const key=JSON.stringify([e.code,e.type,e.date,e.time||'',e.title]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a,b)=>(b.date||b.period||'').localeCompare(a.date||a.period||'') || (b.time||'').localeCompare(a.time||''));
  return res.status(200).json({events:events.slice(0,160),sources:SOURCES.map((s,i)=>({id:s.id,label:s.title,url:s.url,status:bundles[i].status,checkedAt:bundles[i].ts?new Date(bundles[i].ts).toISOString():null}))});
}
module.exports = handler;
module.exports._test = {normalizeRow,normalizedDate,SOURCES};
