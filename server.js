const express=require('express'),helmet=require('helmet'),rateLimit=require('express-rate-limit'),{DatabaseSync}=require('node:sqlite'),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const PROD=process.env.NODE_ENV==='production',PORT=+process.env.PORT||3100,RADIUS=+process.env.CHECKIN_RADIUS_M||200;
const DB_PATH=process.env.DB_PATH||'./data/autolek.db';fs.mkdirSync(path.dirname(DB_PATH),{recursive:true});
let SECRET=process.env.JWT_SECRET;const SF=path.join(path.dirname(DB_PATH),'jwt.secret');
if(!SECRET||SECRET.length<32){try{SECRET=fs.readFileSync(SF,'utf8').trim()}catch{}
 if(!SECRET||SECRET.length<32){SECRET=require('crypto').randomBytes(48).toString('hex');fs.writeFileSync(SF,SECRET,{mode:0o600})}}
const db=new DatabaseSync(DB_PATH);db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,username TEXT UNIQUE NOT NULL,hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN('admin','staff')),active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL,phone TEXT,address TEXT NOT NULL,lat REAL,lng REAL);
CREATE TABLE IF NOT EXISTS routes(id INTEGER PRIMARY KEY,date TEXT NOT NULL,staff_id INTEGER NOT NULL REFERENCES users(id),start TEXT,target INTEGER);
CREATE TABLE IF NOT EXISTS stops(id INTEGER PRIMARY KEY,route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,customer_id INTEGER NOT NULL REFERENCES customers(id),seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY,stop_id INTEGER,route_id INTEGER,customer_id INTEGER,staff_id INTEGER,ts TEXT NOT NULL,lat REAL,lng REAL,accuracy REAL,distance REAL,outcome TEXT NOT NULL,notes TEXT);
CREATE TABLE IF NOT EXISTS collections(id INTEGER PRIMARY KEY,staff_id INTEGER NOT NULL REFERENCES users(id),customer_id INTEGER NOT NULL REFERENCES customers(id),amount REAL NOT NULL,notes TEXT,status TEXT NOT NULL CHECK(status IN('pending','confirmed','rejected')),created_at TEXT NOT NULL,decided_at TEXT,decided_by INTEGER,busy_status TEXT,busy_vch TEXT,busy_error TEXT);
CREATE INDEX IF NOT EXISTS ix_routes ON routes(date,staff_id);CREATE INDEX IF NOT EXISTS ix_visits ON visits(ts);CREATE INDEX IF NOT EXISTS ix_vstop ON visits(stop_id);CREATE INDEX IF NOT EXISTS ix_col ON collections(status,created_at);`);
if(!db.prepare('PRAGMA table_info(customers)').all().some(c=>c.name==='created_by'))db.exec('ALTER TABLE customers ADD COLUMN created_by INTEGER');
if(!db.prepare('PRAGMA table_info(customers)').all().some(c=>c.name==='busy_name'))db.exec('ALTER TABLE customers ADD COLUMN busy_name TEXT');
if(!db.prepare('PRAGMA table_info(collections)').all().some(c=>c.name==='wa_status'))db.exec('ALTER TABLE collections ADD COLUMN wa_status TEXT');
if(!db.prepare('PRAGMA table_info(collections)').all().some(c=>c.name==='wa_error'))db.exec('ALTER TABLE collections ADD COLUMN wa_error TEXT');
db.prepare("UPDATE collections SET busy_status='failed',busy_error='BUSY post was interrupted' WHERE busy_status='posting'").run();
db.prepare("UPDATE collections SET wa_status='failed',wa_error='WhatsApp send was interrupted' WHERE wa_status='sending'").run();
if(!db.prepare('SELECT 1 FROM users').get()){const pw=process.env.ADMIN_PASSWORD;if(!pw||pw.length<8){console.error('First run: set ADMIN_PASSWORD (8+ chars) in .env');process.exit(1)}
 db.prepare("INSERT INTO users(name,username,hash,role) VALUES('Administrator','admin',?,'admin')").run(bcrypt.hashSync(pw,12));console.log('Created user "admin"')}
const DONE=['Order Taken','Visited - No Order','Follow-up Required'],OUT=[...DONE,'Customer Unavailable','Shop Closed','GPS Exception'];
const DONE_SQL=DONE.map(x=>`'${x}'`).join(',');
const DUMMY=bcrypt.hashSync('x',10),DATE=/^\d{4}-\d{2}-\d{2}$/;
const istToday=()=>new Date().toLocaleDateString('en-CA',{timeZone:process.env.TZ_NAME||'Asia/Kolkata'});
const num=v=>v===null||v===undefined||v===''?null:Number(v);
const okLat=v=>v===null||(Number.isFinite(v)&&Math.abs(v)<=90),okLng=v=>v===null||(Number.isFinite(v)&&Math.abs(v)<=180);
const hav=(a,b,c,d)=>{const r=x=>x*Math.PI/180,h=Math.sin(r(c-a)/2)**2+Math.cos(r(a))*Math.cos(r(c))*Math.sin(r(d-b)/2)**2;return 12742000*Math.asin(Math.sqrt(h))};
const app=express();if(PROD)app.set('trust proxy',1);
app.use(helmet({referrerPolicy:{policy:'strict-origin-when-cross-origin'},contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'","https://unpkg.com"],styleSrc:["'self'","'unsafe-inline'","https://unpkg.com"],imgSrc:["'self'","data:","https://*.tile.openstreetmap.org","https://unpkg.com"],connectSrc:["'self'"],'upgrade-insecure-requests':PROD?[]:null}}}));
app.use(express.json({limit:'50kb'}));
const cookie=(req,n)=>{const hit=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(n+'='));return hit?hit.slice(n.length+1):''};
const cookieOpts=req=>({httpOnly:true,sameSite:'strict',secure:!!req.secure||String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https',path:'/'});
const auth=(req,res,next)=>{try{const p=jwt.verify(cookie(req,'t')||'',SECRET);const u=db.prepare('SELECT id,name,username,role FROM users WHERE id=? AND active=1').get(p.id);if(!u)throw 0;req.user=u;next()}catch{res.status(401).json({error:'Sign in required'})}};
const admin=(req,res,next)=>req.user.role==='admin'?next():res.status(403).json({error:'Admin only'});
const bad=(res,m)=>res.status(400).json({error:m});
const api=express.Router();
api.post('/login',rateLimit({windowMs:15*60e3,limit:10,standardHeaders:true,message:{error:'Too many attempts. Try again in 15 minutes.'}}),(req,res)=>{
 const b=req.body||{},u=db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(String(b.username||'').trim().toLowerCase());
 const ok=bcrypt.compareSync(String(b.password||''),u?u.hash:DUMMY);if(!u||!ok)return res.status(401).json({error:'Wrong username or password'});
 const keep=!!b.remember,ms=keep?30*24*36e5:12*36e5;
 res.cookie('t',jwt.sign({id:u.id},SECRET,{expiresIn:keep?'30d':'12h'}),{...cookieOpts(req),maxAge:ms});res.json({user:{id:u.id,name:u.name,role:u.role}})});
api.post('/logout',(req,res)=>{res.clearCookie('t',cookieOpts(req));res.json({ok:1})});
api.use(auth);
api.get('/me',(req,res)=>res.json({user:req.user}));
// users
api.get('/users',admin,(req,res)=>res.json({users:db.prepare('SELECT id,name,username,role,active FROM users ORDER BY name').all()}));
api.post('/users',admin,(req,res)=>{const{name,username,password}=req.body||{};const un=String(username||'').trim().toLowerCase();
 if(!name||!/^[a-z0-9._-]{3,30}$/.test(un))return bad(res,'Name and a 3-30 char username (letters, digits . _ -) required');if(String(password||'').length<8)return bad(res,'Password must be 8+ characters');
 try{db.prepare("INSERT INTO users(name,username,hash,role) VALUES(?,?,?,'staff')").run(String(name).trim().slice(0,80),un,bcrypt.hashSync(password,12));res.json({ok:1})}catch{res.status(409).json({error:'Username already exists'})}});
api.patch('/users/:id',admin,(req,res)=>{const id=+req.params.id,{active,password}=req.body||{};
 if(active!==undefined){if(id===req.user.id)return bad(res,'You cannot deactivate yourself');db.prepare('UPDATE users SET active=? WHERE id=?').run(active?1:0,id)}
 if(password!==undefined){if(String(password).length<8)return bad(res,'Password must be 8+ characters');db.prepare('UPDATE users SET hash=? WHERE id=?').run(bcrypt.hashSync(password,12),id)}res.json({ok:1})});
// customers
api.get('/customers',admin,async(req,res)=>{const busy=await syncBusyParties();res.json({customers:db.prepare('SELECT c.*,u.name added_by FROM customers c LEFT JOIN users u ON u.id=c.created_by ORDER BY c.name').all(),busy})});
api.get('/customers/pick',async(req,res)=>{const busy=await syncBusyParties();res.json({customers:db.prepare('SELECT id,name,phone,address,busy_name FROM customers ORDER BY name').all(),busy})});
api.post('/customers/sync-busy',admin,async(req,res)=>{busyPartyCache={at:0,data:null};const busy=await syncBusyParties();if(!busy.ok)return res.status(502).json({error:busy.error||'Could not read BUSY parties'});res.json({ok:1,busy,customers:db.prepare('SELECT c.*,u.name added_by FROM customers c LEFT JOIN users u ON u.id=c.created_by ORDER BY c.name').all()})});
api.post('/customers',(req,res)=>{const b=req.body||{},lat=num(b.lat),lng=num(b.lng),acc=num(b.accuracy),staff=req.user.role!=='admin';
 const name=String(b.name||'').trim(),phone=String(b.phone||'').trim(),busyName=String(b.busy_name||'').trim();let address=String(b.address||'').trim();
 if(!name)return bad(res,'Shop name is required');
 if(!okLat(lat)||!okLng(lng)||(lat===null)!==(lng===null))return bad(res,'Enter valid latitude and longitude together');
 if(staff){if(!/^[0-9+\-\s]{7,15}$/.test(phone))return bad(res,'Enter a valid phone number');
  if(lat===null)return bad(res,'GPS location is required. Turn on location and try again.');
  if(acc!==null&&acc>100)return bad(res,`GPS is not accurate enough (${Math.round(acc)} m). Wait a few seconds or step outside, then retry.`);
  if(!address)address='Added in field'}
 else if(!address)return bad(res,'Address is required');
 if(phone){const d=db.prepare("SELECT name FROM customers WHERE REPLACE(REPLACE(phone,' ',''),'-','')=?").get(phone.replace(/[\s-]/g,''));if(d)return res.status(409).json({error:`A shop with this phone number already exists: ${d.name}`})}
 db.exec('BEGIN');try{
  const r=db.prepare('INSERT INTO customers(name,phone,address,lat,lng,created_by,busy_name) VALUES(?,?,?,?,?,?,?)').run(name.slice(0,120),phone.slice(0,20),address.slice(0,250),lat,lng,staff?req.user.id:null,(busyName||name).slice(0,120));
  let stopId=null;
  if(staff){const date=istToday(),rt=db.prepare('SELECT id FROM routes WHERE date=? AND staff_id=? ORDER BY id DESC').get(date,req.user.id);
   const rid=rt?rt.id:db.prepare('INSERT INTO routes(date,staff_id,start,target) VALUES(?,?,?,?)').run(date,req.user.id,'Added in field',1).lastInsertRowid;
   const seq=(db.prepare('SELECT MAX(seq) m FROM stops WHERE route_id=?').get(rid).m||0)+1;
   stopId=db.prepare('INSERT INTO stops(route_id,customer_id,seq) VALUES(?,?,?)').run(rid,r.lastInsertRowid,seq).lastInsertRowid}
  db.exec('COMMIT');res.json({ok:1,id:r.lastInsertRowid,stop_id:stopId})}catch(e){db.exec('ROLLBACK');throw e}});
api.delete('/customers/:id',admin,(req,res)=>{try{if(db.prepare('SELECT 1 FROM collections WHERE customer_id=?').get(+req.params.id))return res.status(409).json({error:'Customer has cash collections. Keep the record.'});db.prepare('DELETE FROM customers WHERE id=?').run(+req.params.id);res.json({ok:1})}catch{res.status(409).json({error:'Customer is on a route. Remove those routes first.'})}});
api.patch('/customers/:id',admin,(req,res)=>{const id=+req.params.id,b=req.body||{};if(!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id))return bad(res,'Customer not found');
 if(b.busy_name!==undefined)db.prepare('UPDATE customers SET busy_name=? WHERE id=?').run(String(b.busy_name||'').trim().slice(0,120),id);res.json({ok:1})});
const CQ=`SELECT c.id,c.amount,c.notes,c.status,c.created_at,c.decided_at,c.busy_status,c.busy_vch,c.busy_error,c.wa_status,c.wa_error,u.name staff,p.name customer,p.phone,COALESCE(NULLIF(p.busy_name,''),p.name) busy_name FROM collections c JOIN users u ON u.id=c.staff_id JOIN customers p ON p.id=c.customer_id`;
api.get('/collections',(req,res)=>{const adm=req.user.role==='admin';res.json({collections:db.prepare(`${CQ} ${adm?'':'WHERE c.staff_id=?'} ORDER BY CASE c.status WHEN 'pending' THEN 0 ELSE 1 END,c.id DESC LIMIT 500`).all(...(adm?[]:[req.user.id]))})});
api.post('/collections',(req,res)=>{if(req.user.role==='admin')return bad(res,'Staff enter cash collections');
 const b=req.body||{},amount=Math.round(Number(b.amount)*100)/100,notes=String(b.notes||'').trim().slice(0,300),cust=db.prepare('SELECT id FROM customers WHERE id=?').get(+b.customer_id);
 if(!cust)return bad(res,'Pick a customer');if(!Number.isFinite(amount)||amount<=0||amount>10000000)return bad(res,'Enter a cash amount greater than 0');
 const r=db.prepare("INSERT INTO collections(staff_id,customer_id,amount,notes,status,created_at) VALUES(?,?,?,?, 'pending',?)").run(req.user.id,cust.id,amount,notes,new Date().toISOString());
 res.json({ok:1,id:r.lastInsertRowid})});
let busyChain=Promise.resolve();
function withBusy(fn){const run=busyChain.then(fn,fn);busyChain=run.then(()=>{},()=>{});return run}
const AGENT_KEY_FILE=path.join(path.dirname(DB_PATH),'busy-agent.key');
let BUSY_AGENT_KEY=String(process.env.BUSY_AGENT_KEY||'').trim();
if(BUSY_AGENT_KEY.length<16){try{BUSY_AGENT_KEY=fs.readFileSync(AGENT_KEY_FILE,'utf8').trim()}catch{}
 if(BUSY_AGENT_KEY.length<16){BUSY_AGENT_KEY=require('crypto').randomBytes(24).toString('hex');fs.writeFileSync(AGENT_KEY_FILE,BUSY_AGENT_KEY)}}
const busyAgent={at:0,name:'',res:null};
const busyJobs=new Map();
let busyJobSeq=1;
function agentOnline(){return Date.now()-busyAgent.at<25000}
function agentKey(req){return String(req.headers['x-busy-key']||'')===BUSY_AGENT_KEY}
function takeBusyJob(){for(const job of busyJobs.values()){if(job.status==='queued'){job.status='running';return job}}return null}
function pushBusyJob(res){const job=takeBusyJob();if(!job)return false;res.json({ok:1,job:{id:job.id,type:job.type,party:job.party||'',amount:job.amount||'',narration:job.narration||'',vch:job.vch||''}});return true}
function runBusyScript(file,args=[],timeoutMs=120000){return new Promise(resolve=>{
 const ps=path.join(process.env.WINDIR||'C:\\Windows','SysWOW64','WindowsPowerShell','v1.0','powershell.exe');
 const script=path.join(__dirname,'busy',file);
 if(!fs.existsSync(script))return resolve({ok:false,error:'BUSY helper is missing'});
 const child=spawn(ps,['-NoProfile','-ExecutionPolicy','Bypass','-File',script,...args],{windowsHide:true});
 let out='',err='';const t=setTimeout(()=>{child.kill();resolve({ok:false,error:'BUSY helper timed out'})},timeoutMs);
 child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
 child.on('error',e=>{clearTimeout(t);resolve({ok:false,error:e.message})});
 child.on('close',()=>{clearTimeout(t);const line=out.trim().split(/\r?\n/).filter(Boolean).pop()||'';
  try{resolve(JSON.parse(line))}catch{resolve({ok:false,error:(err||out||'BUSY helper failed').replace(/\s+/g,' ').slice(0,400)})}})})}
function runBusyJob(file,args=[],timeoutMs=120000){
 if(!agentOnline())return runBusyScript(file,args,timeoutMs);
 const job={id:String(busyJobSeq++),type:file.replace(/\.ps1$/,''),status:'queued',party:'',amount:'',narration:'',vch:''};
 for(let i=0;i<args.length;i+=2){const k=String(args[i]||'').replace(/^-/,'').toLowerCase();if(k)job[k]=String(args[i+1]||'')}
 return new Promise(resolve=>{
  job.resolve=data=>{clearTimeout(job.timer);resolve(data)};
  job.timer=setTimeout(()=>{if(busyJobs.get(job.id)===job){busyJobs.delete(job.id);resolve({ok:false,error:'BUSY laptop did not finish in time'})}},timeoutMs);
  busyJobs.set(job.id,job);
  if(busyAgent.res){const waiting=busyAgent.res;busyAgent.res=null;pushBusyJob(waiting)}
 })}
let busyPartyCache={at:0,data:null};
async function loadBusyParties(){if(busyPartyCache.data&&Date.now()-busyPartyCache.at<120000)return busyPartyCache.data;
 if(busyPartyCache.data){withBusy(()=>runBusyJob('list-parties.ps1')).then(data=>{if(data.ok)busyPartyCache={at:Date.now(),data}}).catch(()=>{});return busyPartyCache.data}
 const data=await withBusy(()=>runBusyJob('list-parties.ps1'));if(data.ok)busyPartyCache={at:Date.now(),data};return data}
async function syncBusyParties(){const data=await loadBusyParties();if(!data.ok)return data;
 const parties=Array.isArray(data.parties)?data.parties:data.parties?[data.parties]:[];
 const find=db.prepare('SELECT id FROM customers WHERE lower(name)=lower(?) OR lower(COALESCE(busy_name,\'\'))=lower(?)');
 const ins=db.prepare('INSERT INTO customers(name,phone,address,busy_name) VALUES(?,?,?,?)');
 for(const p of parties){const name=String(p.name||'').trim();if(!name)continue;if(!find.get(name,name))ins.run(name.slice(0,120),'','BUSY party',name.slice(0,120))}
 return {...data,parties}}
function postBusyReceipt(party,amount,narration){return runBusyJob('post-receipt.ps1',['-Party',party,'-Amount',String(amount),'-Narration',narration||''],240000)}
function busyVchCode(v){const n=Math.trunc(Number(v));return Number.isFinite(n)&&n>0?String(n):String(v||'').trim()}
const receiptDir=()=>path.resolve(path.dirname(DB_PATH),'receipts');
function receiptFile(token){if(!/^[a-f0-9]{32}$/.test(token))return '';const file=path.join(receiptDir(),token+'.pdf');return fs.existsSync(file)?file:''}
function receiptPdf(info){
 const lines=['BUSY RECEIPT','Company: '+(info.company||''),'Party: '+(info.party||''),'Amount: Rs. '+(info.amount||''),'Date: '+(info.date||''),'Voucher: '+(info.vch||''),'Note: '+(info.narration||'')];
 const text=lines.map((l,i)=>`BT /F1 12 Tf 40 ${740-i*22} Td (${String(l).replace(/[\\()]/g,' ')}) Tj ET`).join('\n');
 const objs=[
  '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n',
  '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n',
  '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources<< /Font<< /F1 5 0 R >> >> >>endobj\n',
  `4 0 obj<< /Length ${Buffer.byteLength(text)} >>stream\n${text}\nendstream endobj\n`,
  '5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n'
 ];
 let pdf='%PDF-1.4\n',off=[0];
 for(const o of objs){off.push(Buffer.byteLength(pdf));pdf+=o}
 const xref=Buffer.byteLength(pdf);
 pdf+=`xref\n0 6\n0000000000 65535 f \n`+off.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF\n`;
 return pdf}
async function sendBusyReceipt(vch,party,amount,narration){
 const info=await runBusyJob('send-receipt.ps1',['-Vch',busyVchCode(vch),'-Party',party||'','-Amount',String(amount||''),'-Narration',narration||''],120000);
 if(!info.ok)return {ok:false,sms:'failed',error:info.error||'BUSY receipt details were not read',phone:info.phone};
 const dir=receiptDir();fs.mkdirSync(dir,{recursive:true});
 const token=require('crypto').randomBytes(16).toString('hex'),file=path.join(dir,token+'.pdf');
 fs.writeFileSync(file,receiptPdf(info));
 let publicBase=''; try{publicBase=fs.readFileSync(path.join(path.dirname(DB_PATH),'public-url.txt'),'utf8').trim().replace(/\/$/,'')}catch{}
 const pdfUrl=(publicBase||('http://127.0.0.1:'+PORT))+'/back/r/'+token+'.pdf';
 const amt=Number(info.amount||amount||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
 const message=`Dear '${info.party||party}' , Please find attached 'Receipt' for Rs. ${amt}. Regards, ${info.company||''} ${pdfUrl}`;
 let gateway=process.env.WA_GATEWAY||'';
 if(!gateway){try{gateway=fs.readFileSync(path.join(path.dirname(DB_PATH),'wa-gateway.txt'),'utf8').trim()}catch{}}
 if(!gateway)gateway='http://127.0.0.1:3000/send';
 const key=process.env.WA_KEY||'mysecret123';
 try{
  const r=await fetch(gateway+'?key='+encodeURIComponent(key)+'&wait=1&phoneNo='+encodeURIComponent(info.phone)+'&text='+encodeURIComponent(message));
  const body=await r.json().catch(()=>({}));
  if(!r.ok||body.ok===false)return {ok:false,sms:'failed',phone:info.phone,error:body.error||('WhatsApp gateway returned '+r.status)};
  return {ok:true,sms:'sent',phone:info.phone,vch:info.vch};
 }catch(e){return {ok:false,sms:'failed',phone:info.phone,error:String(e&&e.message||'WhatsApp gateway is not running').slice(0,400)}}
}
function saveWhatsApp(id,sent){db.prepare('UPDATE collections SET wa_status=?,wa_error=? WHERE id=?').run(sent&&sent.sms==='sent'?'sent':'failed',sent&&sent.sms==='sent'?null:String((sent&& (sent.smsError||sent.error))||'WhatsApp not sent').slice(0,400),id)}
api.post('/collections/:id/confirm',admin,async(req,res)=>{const row=db.prepare(`${CQ} WHERE c.id=?`).get(+req.params.id);if(!row)return bad(res,'Collection not found');
 if(row.status==='rejected')return bad(res,'This collection was rejected');
 if(row.status==='confirmed'&&row.busy_status==='posted'){
  if(row.wa_status==='sent')return res.json({ok:1,collection:row});
  const claimed=db.prepare("UPDATE collections SET wa_status='sending',wa_error=NULL WHERE id=? AND busy_status='posted' AND IFNULL(wa_status,'') NOT IN ('sent','sending')").run(row.id);
  if(!claimed.changes)return bad(res,'WhatsApp send is already running');
  const sent=await withBusy(()=>sendBusyReceipt(row.busy_vch,row.busy_name,row.amount,`Cash collection #${row.id} ${row.customer}`));
  saveWhatsApp(row.id,sent);
  return res.json({ok:1,busy:{ok:true,vch:row.busy_vch,sms:sent.sms,smsError:sent.error||sent.smsError},collection:db.prepare(`${CQ} WHERE c.id=?`).get(row.id)});
 }
 const party=String(row.busy_name||'').trim();if(!party)return bad(res,'Set the BUSY party name first');if(/[\r\n"]/.test(party))return bad(res,'BUSY party name has invalid characters');
 const stale=new Date(Date.now()-300000).toISOString();
 const claimed=db.prepare("UPDATE collections SET status='confirmed',decided_at=?,decided_by=?,busy_status='posting',busy_error=NULL,wa_status=NULL,wa_error=NULL WHERE id=? AND status!='rejected' AND IFNULL(busy_status,'')!='posted' AND (IFNULL(busy_status,'')!='posting' OR decided_at IS NULL OR decided_at<?)").run(new Date().toISOString(),req.user.id,row.id,stale);
 if(!claimed.changes)return bad(res,'BUSY post is already running');
 const posted=await withBusy(async()=>{
  const busy=await postBusyReceipt(party,row.amount,`Cash collection #${row.id} ${row.customer}`);
  if(!busy.ok)return {busy};
  const sent=await sendBusyReceipt(busy.vchCode||busy.vch,party,row.amount,`Cash collection #${row.id} ${row.customer}`);
  return {busy:{...busy,sms:sent.sms,smsError:sent.error||sent.smsError,phone:sent.phone},sent};
 });
 const busy=posted.busy;
 db.prepare('UPDATE collections SET busy_status=?,busy_vch=?,busy_error=? WHERE id=?').run(busy.ok?'posted':'failed',busy.ok?busyVchCode(busy.vchCode||busy.vch):null,busy.ok?null:String(busy.error||'BUSY post failed').slice(0,400),row.id);
 if(busy.ok)saveWhatsApp(row.id,posted.sent||busy);
 res.json({ok:1,busy,collection:db.prepare(`${CQ} WHERE c.id=?`).get(row.id)})});
api.post('/collections/:id/reject',admin,(req,res)=>{const row=db.prepare('SELECT id,status FROM collections WHERE id=?').get(+req.params.id);if(!row)return bad(res,'Collection not found');
 if(row.status==='confirmed')return bad(res,'Confirmed collections cannot be rejected');
 db.prepare("UPDATE collections SET status='rejected',decided_at=?,decided_by=? WHERE id=?").run(new Date().toISOString(),req.user.id,row.id);res.json({ok:1})});
// routes
api.get('/routes',(req,res)=>{const date=String(req.query.date||istToday());if(!DATE.test(date))return bad(res,'Bad date');const adm=req.user.role==='admin';
 const rs=db.prepare(`SELECT r.id,r.date,r.start,r.target,r.staff_id,u.name staff FROM routes r JOIN users u ON u.id=r.staff_id WHERE r.date=? ${adm?'':'AND r.staff_id=?'} ORDER BY r.id`).all(...(adm?[date]:[date,req.user.id]));
 const q=db.prepare(`SELECT s.id,s.seq,s.customer_id,c.name,c.address,c.phone,c.lat,c.lng,EXISTS(SELECT 1 FROM visits v WHERE v.stop_id=s.id AND v.outcome IN(${DONE_SQL})) done FROM stops s JOIN customers c ON c.id=s.customer_id WHERE s.route_id=? ORDER BY s.seq`);
 rs.forEach(r=>r.stops=q.all(r.id).map(s=>({...s,done:!!s.done})));res.json({routes:rs})});
api.post('/routes',admin,(req,res)=>{const{date,staff_id,start,target,customer_ids}=req.body||{};
 if(!DATE.test(String(date)))return bad(res,'Pick a date');const st=db.prepare("SELECT id FROM users WHERE id=? AND role='staff' AND active=1").get(+staff_id);if(!st)return bad(res,'Pick an active staff member');
 const ids=[...new Set((Array.isArray(customer_ids)?customer_ids:[]).map(Number))];if(!ids.length||ids.length>100)return bad(res,'Select 1-100 customers');
 const ex=db.prepare('SELECT 1 FROM customers WHERE id=?');if(ids.some(i=>!ex.get(i)))return bad(res,'Unknown customer selected');
 db.exec('BEGIN');try{const r=db.prepare('INSERT INTO routes(date,staff_id,start,target) VALUES(?,?,?,?)').run(date,st.id,String(start||'').slice(0,120),Math.min(+target||ids.length,100));
  const ins=db.prepare('INSERT INTO stops(route_id,customer_id,seq) VALUES(?,?,?)');ids.forEach((c,i)=>ins.run(r.lastInsertRowid,c,i+1));db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}res.json({ok:1})});
api.delete('/routes/:id',admin,(req,res)=>{db.prepare('DELETE FROM routes WHERE id=?').run(+req.params.id);res.json({ok:1})});
// visits: server decides time, distance and validity
api.post('/visits',(req,res)=>{const b=req.body||{};let out=b.outcome;if(!OUT.includes(out)||out==='GPS Exception')return bad(res,'Invalid outcome');
 const s=db.prepare('SELECT s.id,s.customer_id,r.id route_id,r.staff_id,r.date,c.lat clat,c.lng clng FROM stops s JOIN routes r ON r.id=s.route_id JOIN customers c ON c.id=s.customer_id WHERE s.id=?').get(+b.stop_id);
 if(!s||s.staff_id!==req.user.id)return res.status(403).json({error:'This stop is not assigned to you'});if(s.date!==istToday())return bad(res,'This stop is not for today');
 if(db.prepare(`SELECT 1 FROM visits WHERE stop_id=? AND outcome IN(${DONE_SQL})`).get(s.id))return res.status(409).json({error:'Stop already completed'});
 const lat=num(b.lat),lng=num(b.lng),acc=num(b.accuracy),gps=lat!==null&&lng!==null&&okLat(lat)&&okLng(lng);let dist=null;
 if(gps&&s.clat!==null)dist=hav(lat,lng,s.clat,s.clng);
 if(DONE.includes(out)&&(!gps||(dist!==null&&dist>RADIUS)||(acc!==null&&acc>RADIUS)))out='GPS Exception';
 db.prepare('INSERT INTO visits(stop_id,route_id,customer_id,staff_id,ts,lat,lng,accuracy,distance,outcome,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(s.id,s.route_id,s.customer_id,req.user.id,new Date().toISOString(),gps?lat:null,gps?lng:null,acc,dist,out,String(b.notes||'').slice(0,500));
 res.json({outcome:out,distance:dist,message:out==='GPS Exception'&&b.outcome!==out?`Saved as GPS exception for admin review (outside ${RADIUS} m, weak GPS, or GPS off).`:'Visit saved'})});
const VQ=`SELECT v.ts,u.name staff,c.name customer,v.outcome,v.lat,v.lng,ROUND(v.distance) distance,v.notes FROM visits v LEFT JOIN users u ON u.id=v.staff_id LEFT JOIN customers c ON c.id=v.customer_id`;
api.get('/visits',(req,res)=>{const adm=req.user.role==='admin';res.json({visits:db.prepare(`${VQ} ${adm?'':'WHERE v.staff_id=?'} ORDER BY v.id DESC LIMIT 500`).all(...(adm?[]:[req.user.id]))})});
api.get('/visits.csv',admin,(req,res)=>{const rows=db.prepare(VQ+' ORDER BY v.id DESC').all(),cols=['ts','staff','customer','outcome','lat','lng','distance','notes'];
 const f=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};
 res.type('text/csv').attachment('autolek-visits.csv').send([cols.join(','),...rows.map(r=>cols.map(c=>f(r[c])).join(','))].join('\r\n'))});
app.post('/busy-agent/hello',(req,res)=>{if(!agentKey(req))return res.status(401).json({error:'Bad agent key'});busyAgent.at=Date.now();busyAgent.name=String((req.body||{}).name||'laptop').slice(0,80);res.json({ok:1})});
app.get('/busy-agent/job',(req,res)=>{if(!agentKey(req))return res.status(401).json({error:'Bad agent key'});busyAgent.at=Date.now();if(pushBusyJob(res))return;
 const t=setTimeout(()=>{if(busyAgent.res===res){busyAgent.res=null;if(!res.headersSent)res.json({ok:1,job:null})}},20000);
 busyAgent.res=res;req.on('close',()=>{clearTimeout(t);if(busyAgent.res===res)busyAgent.res=null})});
app.post('/busy-agent/result',(req,res)=>{if(!agentKey(req))return res.status(401).json({error:'Bad agent key'});busyAgent.at=Date.now();
 const body=req.body||{},job=busyJobs.get(String(body.id||''));if(!job)return res.status(404).json({error:'Job not found'});
 busyJobs.delete(job.id);job.resolve(body.result&&typeof body.result==='object'?body.result:{ok:false,error:'BUSY laptop returned no result'});res.json({ok:1})});
api.get('/busy-status',admin,(req,res)=>res.json({agent:agentOnline(),name:busyAgent.name||'',local:!agentOnline()}));
app.use('/api',api);
app.use('/back/api',api);
function sendReceiptPdf(req,res){const file=receiptFile(String(req.params.token||''));if(!file)return res.status(404).end();res.type('application/pdf').sendFile(file)}
app.get('/r/:token.pdf',sendReceiptPdf);
app.get('/back/r/:token.pdf',sendReceiptPdf);
app.get(['/','/back','/staff'],(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.use('/back',express.static(path.join(__dirname,'public')));
app.use(express.static(path.join(__dirname,'public')));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'Server error'})});
app.listen(PORT,()=>console.log('AutoLek Route Manager on :'+PORT));
