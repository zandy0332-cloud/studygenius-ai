const http=require('node:http'),fs=require('node:fs'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {ANTHROPIC_API_KEY:KEY,PORT=3000,DB_PATH='data.db',NODE_ENV}=process.env;
const LIMIT=5,MAX_DAILY=Number(process.env.MAX_DAILY)||100;
const db=new DatabaseSync(DB_PATH);
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,salt TEXT,hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER,expires INTEGER);
CREATE TABLE IF NOT EXISTS usage(uid INTEGER,day TEXT,n INTEGER,PRIMARY KEY(uid,day));
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY,uid INTEGER,tool TEXT,result TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP);`);
const q=(s,...a)=>db.prepare(s).get(...a),run=(s,...a)=>db.prepare(s).run(...a);
const PROMPTS={
homework:'Explain the answer step by step so the student learns. End with one check-your-understanding question.',
math:'Solve step by step, explaining each step. Check the final answer. Use plain-text math.',
quiz:'Write 8 multiple-choice questions on the material. Put an answer key with short explanations at the end.',
flashcards:'Make 12 flashcards from the material, each as "Q:" and "A:" lines.',
planner:'Make a realistic day-by-day study schedule with breaks and review days from these exams and dates.',
summary:'Summarize these study notes with headings, key ideas and terms to remember.'};
const hash=(p,s)=>crypto.scryptSync(p,s,64).toString('hex');
const digest=t=>crypto.createHash('sha256').update(t).digest('hex');
const today=()=>new Date().toISOString().slice(0,10);
const tries=new Map();setInterval(()=>tries.clear(),900000).unref();

function send(res,code,data,headers={}){res.writeHead(code,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(data))}
async function body(req){
  if(!req.headers['content-type']?.startsWith('application/json'))throw [415,'Send JSON'];
  let size=0;const parts=[];
  for await(const c of req){size+=c.length;if(size>7e6)throw [413,'File too large (5 MB max)'];parts.push(c)}
  try{return JSON.parse(Buffer.concat(parts))||{}}catch{throw [400,'Invalid request']}
}
const cookie=(t,age)=>`sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${NODE_ENV==='production'?'; Secure':''}`;
function session(uid){
  const t=crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions VALUES(?,?,?)',digest(t),uid,Date.now()+6048e5);
  return {'Set-Cookie':cookie(t,604800)};
}
async function ai(tool,text,pdf){
  const content=[];
  if(pdf)content.push({type:'document',source:{type:'base64',media_type:'application/pdf',data:pdf}});
  content.push({type:'text',text:text||'Use the attached notes.'});
  const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',signal:AbortSignal.timeout(90000),
    headers:{'content-type':'application/json','x-api-key':KEY,'anthropic-version':'2023-06-01'},
    body:JSON.stringify({model:'claude-haiku-5-5',max_tokens:3000,system:'You are a patient study tutor. '+PROMPTS[tool]+' Today is '+today()+'.',messages:[{role:'user',content}]})});
  if(!r.ok){console.error('AI error',r.status,await r.text());throw [502,'The AI service failed. Try again.']}
  const d=await r.json();
  return d.content.filter(b=>b.type==='text').map(b=>b.text).join('\n');
}
async function api(req,res){
  const path=req.url,token=/(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1];
  const user=token&&q('SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.uid WHERE token=? AND expires>?',digest(token),Date.now());
  if(path==='/api/signup'||path==='/api/login'){
    const ip=req.socket.remoteAddress,n=(tries.get(ip)||0)+1;tries.set(ip,n);
    if(n>30)throw [429,'Too many attempts. Wait 15 minutes.'];
    const b=await body(req),email=String(b.email||'').trim().toLowerCase(),pw=String(b.password||'');
    if(!/^\S+@\S+\.\S+$/.test(email)||pw.length<8||pw.length>200)throw [400,'Enter a valid email and a password of 8+ characters'];
    let u=q('SELECT * FROM users WHERE email=?',email);
    if(path==='/api/signup'){
      if(u)throw [409,'That email already has an account'];
      const salt=crypto.randomBytes(16).toString('hex');
      u={id:run('INSERT INTO users(email,salt,hash) VALUES(?,?,?)',email,salt,hash(pw,salt)).lastInsertRowid};
    }else if(!u||!crypto.timingSafeEqual(Buffer.from(u.hash),Buffer.from(hash(pw,u.salt))))throw [401,'Wrong email or password'];
    return send(res,200,{ok:true},session(u.id));
  }
  if(!user)throw [401,'Please log in'];
  const used=()=>q('SELECT n FROM usage WHERE uid=? AND day=?',user.id,today())?.n||0;
  if(path==='/api/me')return send(res,200,{email:user.email,left:LIMIT-used(),history:db.prepare('SELECT tool,result,at FROM history WHERE uid=? ORDER BY id DESC LIMIT 10').all(user.id)});
  if(path==='/api/logout'&&req.method==='POST'){run('DELETE FROM sessions WHERE token=?',digest(token));return send(res,200,{ok:true},{'Set-Cookie':cookie('',0)})}
  if(path==='/api/ai'&&req.method==='POST'){
    const {tool,text='',pdf}=await body(req);
    if(!Object.hasOwn(PROMPTS,tool)||typeof text!=='string'||text.length>20000||(!text.trim()&&!pdf))throw [400,'Add a question, topic or PDF (20,000 characters max)'];
    if(pdf&&(typeof pdf!=='string'||!pdf.startsWith('JVBER')))throw [400,'That is not a PDF'];
    if(!KEY)throw [503,'AI is not set up: add ANTHROPIC_API_KEY to .env'];
    if(used()>=LIMIT)throw [429,'Daily free limit reached. It resets at midnight UTC.'];
    if(q('SELECT COALESCE(SUM(n),0) t FROM usage WHERE day=?',today()).t>=MAX_DAILY)throw [429,'StudyGenius is at capacity today. Try tomorrow.'];
    run('INSERT INTO usage VALUES(?,?,1) ON CONFLICT(uid,day) DO UPDATE SET n=n+1',user.id,today());
    const day=today();
    try{
      const result=await ai(tool,text,pdf);
      run('INSERT INTO history(uid,tool,result) VALUES(?,?,?)',user.id,tool,result);
      return send(res,200,{result,left:LIMIT-used()});
    }catch(e){run('UPDATE usage SET n=n-1 WHERE uid=? AND day=?',user.id,day);throw e}
  }
  throw [404,'Not found'];
}
http.createServer(async(req,res)=>{
  try{
    if(req.url.startsWith('/api/'))return await api(req,res);
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(fs.readFileSync(__dirname+'/public/index.html'));
  }catch(e){
    if(!Array.isArray(e))console.error(e);
    const [code,error]=Array.isArray(e)?e:[500,'Something went wrong'];
    send(res,code,{error});
  }
}).listen(PORT,()=>console.log('Open http://localhost:'+PORT));
