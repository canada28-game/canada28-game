const express = require('express');
const http = require('http');
const https = require('https');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.static(path.join(__dirname, 'public')));

const ADMIN_PASS = '123456';
const DATA_DIR = fs.existsSync('/app/data') ? '/app/data' : __dirname;
const DATA_FILE = path.join(DATA_DIR, 'data.json');

let users = {};
let sockets = {};
const pendingAuth = [];
const pendingActions = [];
let realBetsLog = [];

function hash(pw){ return crypto.createHash('sha256').update(String(pw)).digest('hex'); }
function randBall(){ return Math.floor(Math.random()*10); }

function colorForSum(sum){
  if(sum===0 || sum===27) return 'purple';
  if(sum===13 || sum===14) return 'grey';
  const r = sum % 3;
  if(r===1) return 'green';
  if(r===2) return 'blue';
  return 'red';
}

function makeRandomIssue(issue){
  const a=randBall(), b=randBall(), c=randBall();
  const sum=a+b+c;
  const big=sum>=14, odd=sum%2===1;
  return {issue,a,b,c,sum,text:(big?'大':'小')+','+(odd?'单':'双'),color:colorForSum(sum),big,odd};
}

function makeIssueFromBalls(issue,a,b,c){
  a=Number(a); b=Number(b); c=Number(c);
  const sum=a+b+c;
  const big=sum>=14, odd=sum%2===1;
  return {issue,a,b,c,sum,text:(big?'大':'小')+','+(odd?'单':'双'),color:colorForSum(sum),big,odd};
}

function checkWin(type,res,num){
  if(res.sum===13 || res.sum===14){
    if(['大单','大双','小单','小双'].includes(type)) return false;
  }
  if(type==='特码') return num===res.sum;
  if(type==='大') return res.big;
  if(type==='小') return !res.big;
  if(type==='单') return res.odd;
  if(type==='双') return !res.odd;
  if(type==='大单') return res.big&&res.odd;
  if(type==='大双') return res.big&&!res.odd;
  if(type==='小单') return !res.big&&res.odd;
  if(type==='小双') return !res.big&&!res.odd;
  if(type==='极大') return res.sum>=22&&res.sum<=27;
  if(type==='极小') return res.sum>=0&&res.sum<=5;
  if(type==='豹子') return res.a===res.b&&res.b===res.c;
  if(type==='对子') return res.a===res.b||res.b===res.c||res.a===res.c;
  if(type==='顺子'){const arr=[res.a,res.b,res.c].sort((x,y)=>x-y);return arr[1]===arr[0]+1&&arr[2]===arr[1]+1;}
  return false;
}

function rateOf(type,num){
  if(['大','小','单','双'].includes(type)) return 2;
  if(type==='大单') return 4.2;
  if(type==='小单') return 5;
  if(type==='大双') return 5;
  if(type==='小双') return 4.2;
  if(type==='极大'||type==='极小') return 15;
  if(type==='豹子') return 50;
  if(type==='顺子') return 12;
  if(type==='对子') return 3;
  if(type==='特码'){
    const map={0:188,1:88,2:58,3:38,4:28,5:20,6:18,7:17,8:16,9:15,10:14,11:13,12:13,13:12,14:12,15:13,16:13,17:14,18:15,19:16,20:17,21:18,22:20,23:28,24:38,25:58,26:88,27:188};
    return map[num]||15;
  }
  return 2;
}

function ballSpan(n,colorClass){
  return `<span class="ball ${colorClass}">${n}</span>`;
}

function resultHtml(res){
  return `${ballSpan(res.a,'purple')} + ${ballSpan(res.b,'purple')} + ${ballSpan(res.c,'purple')} = ${ballSpan(res.sum,res.color)} ${res.text}`;
}

const fakePool = [
  {name:'茶弥',pts:1854},{name:'晚露',pts:1302},{name:'旅团',pts:498},{name:'柳生',pts:435},
  {name:'盛夏',pts:390},{name:'岛津',pts:321},{name:'惊醒',pts:303},{name:'错觉',pts:284},
  {name:'阿怪',pts:252},{name:'雪环',pts:247},{name:'鹿港',pts:238},{name:'琉璃',pts:223},
  {name:'神话',pts:185},{name:'傲王',pts:178},{name:'释然',pts:170},{name:'浩的',pts:165},
  {name:'风花',pts:139},{name:'犹落',pts:134},{name:'安逸',pts:98},{name:'空空',pts:95},
  {name:'柠栀',pts:86},{name:'掌心',pts:67},{name:'偏心',pts:62},{name:'栩栩',pts:58},
  {name:'悲念',pts:56},{name:'梦深',pts:56},{name:'末路',pts:51},{name:'在哪',pts:37},
  {name:'王楷',pts:29},{name:'喜喜',pts:20},{name:'星尘',pts:75},{name:'云卷',pts:60},
  {name:'糖醋',pts:48},{name:'月兔',pts:44},{name:'别停',pts:35},{name:'思念',pts:28}
];

const rooms = {
  demo: {
    key:'demo',
    currentIssue:3524700,
    remain:90,
    endAt: Date.now()+90000,
    isClosed:false,
    history:[],
    chatLog:[],
    fakeBets:[],
    period:90,
    closeAt:15,
    official:false,
    forcedResult:null
  },
  official: {
    key:'official',
    currentIssue:0,
    remain:210,
    endAt: Date.now()+210000,
    isClosed:false,
    history:[],
    chatLog:[],
    fakeBets:[],
    period:210,
    closeAt:30,
    official:true,
    lastOfficialIssue:0
  }
};

for(let i=0;i<15;i++) rooms.demo.history.push(makeRandomIssue(rooms.demo.currentIssue-1-i));

function bjDateKey(offsetDays=0){
  const d = new Date(Date.now() + 8*3600*1000 + offsetDays*86400*1000);
  return `${d.getUTCFullYear()}-${d.getUTCMonth()+1}-${d.getUTCDate()}`;
}

function bjTimeStr(){
  return new Date(Date.now() + 8*3600*1000).toISOString().slice(11,19);
}

function saveData(){
  try{
    const data={
      users,
      pendingAuth,
      pendingActions,
      officialHistory: rooms.official.history
    };
    fs.writeFileSync(DATA_FILE, JSON.stringify(data), 'utf8');
  }catch(e){
    console.log('saveData error', e.message);
  }
}

function loadData(){
  try{
    if(!fs.existsSync(DATA_FILE)) return;
    const raw=fs.readFileSync(DATA_FILE,'utf8');
    if(!raw) return;
    const data=JSON.parse(raw);
    if(data.users) users=data.users;
    if(Array.isArray(data.pendingAuth)) pendingAuth.push(...data.pendingAuth);
    if(Array.isArray(data.pendingActions)) pendingActions.push(...data.pendingActions);
    if(Array.isArray(data.officialHistory)){
      rooms.official.history = data.officialHistory;
      rooms.official.lastOfficialIssue = data.officialHistory[0]?.issue || 0;
    }
  }catch(e){
    console.log('loadData error', e.message);
  }
}
loadData();

function pushMsg(room,msg){
  const r=rooms[room]; if(!r) return;
  msg.room=room;
  r.chatLog.push(msg);
  if(r.chatLog.length>150) r.chatLog.shift();
  io.emit('serverMsg', msg);
}

function vipLevel(vip){ return Number(String(vip).replace(/\D/g,''))||1; }

function publicUser(u){
  return {
    name:u.name,
    id:u.id,
    points:u.points,
    vip:u.vip,
    vipLevel:vipLevel(u.vip),
    approved:u.approved,
    avatar:u.avatar||'',
    rechargeTotal:u.rechargeTotal||0,
    giftClaimed:u.giftClaimed||0
  };
}

function vipFromRecharge(total){
  if(total>=1000) return 'VIP5';
  if(total>=600) return 'VIP4';
  if(total>=300) return 'VIP3';
  if(total>=100) return 'VIP2';
  return 'VIP1';
}

function emitPlayerUpdate(username){
  const u=users[username]; if(!u) return;
  for(const sid in sockets){
    if(sockets[sid]===username){
      io.to(sid).emit('playerUpdate',{points:u.points,records:u.records,player:publicUser(u)});
    }
  }
}

function adminPayload(){
  return {
    pendingAuth: pendingAuth.map(x=>({...x})),
    pendingActions: [...pendingActions],
    realBets: [...realBetsLog]
  };
}

function httpsGetJson(url, cb){
  const mod = url.startsWith('https') ? https : http;
  const req = mod.get(url, { headers: { 'User-Agent':'Mozilla/5.0' } }, res=>{
    let data='';
    res.on('data', ch=>data+=ch);
    res.on('end', ()=>{
      try{ cb(null, JSON.parse(data)); }
      catch(e){ cb(e); }
    });
  });
  req.on('error', e=>cb(e));
  req.setTimeout(8000, ()=>{ req.destroy(new Error('timeout')); });
}

function parseOfficialItem(item){
  if(!item) return null;
  const issue = Number(item.nbr || item.issue || item.qh || item.expect || item.period || 0);
  let a,b,c;

  if(item.num1!==undefined && item.num2!==undefined && item.num3!==undefined){
    a=Number(item.num1); b=Number(item.num2); c=Number(item.num3);
  }else if(item.a!==undefined && item.b!==undefined && item.c!==undefined){
    a=Number(item.a); b=Number(item.b); c=Number(item.c);
  }else if(item.number){
    const nums=String(item.number).match(/\d+/g)||[];
    a=Number(nums[0]); b=Number(nums[1]); c=Number(nums[2]);
  }else if(item.code){
    const nums=String(item.code).match(/\d+/g)||[];
    a=Number(nums[0]); b=Number(nums[1]); c=Number(nums[2]);
  }

  if(!issue || Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c)) return null;
  if(a>9 || b>9 || c>9) return null;
  return makeIssueFromBalls(issue,a,b,c);
}

function mergeOfficialHistory(list){
  const r=rooms.official;
  if(!Array.isArray(list) || !list.length) return;
  const map=new Map();
  for(const it of r.history) map.set(it.issue, it);
  for(const raw of list){
    const parsed=parseOfficialItem(raw);
    if(parsed) map.set(parsed.issue, parsed);
  }
  const merged=Array.from(map.values()).sort((x,y)=>y.issue-x.issue);
  if(merged.length>5000) merged.length=5000;
  r.history=merged;
  if(r.history[0]) {
    r.lastOfficialIssue=Math.max(r.lastOfficialIssue, r.history[0].issue);
    r.currentIssue=r.history[0].issue+1;
  }
  saveData();
  io.emit('officialHistorySync',{history:r.history,currentIssue:r.currentIssue,lastOfficialIssue:r.lastOfficialIssue});
}

function fetchOfficialHistory(){
  httpsGetJson('https://pc2f.cc/api/history?limit=500', (err, data)=>{
    if(!err && data){
      const arr = Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : (Array.isArray(data.list) ? data.list : []));
      if(arr.length) mergeOfficialHistory(arr);
    }
  });
  httpsGetJson('https://pc28.help/api/kj.json?nbr=500', (err, data)=>{
    if(!err && data){
      const arr = Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : []);
      if(arr.length) mergeOfficialHistory(arr);
    }
  });
}

setInterval(()=>{
  const room = Math.random()<0.5 ? 'demo' : 'official';
  const r=rooms[room];
  if(!r || r.isClosed) return;
  if(room==='official' && Math.random()<0.6) return;
  const p = fakePool[Math.floor(Math.random()*fakePool.length)];
  if(p.pts < 5) return;
  const types = ['大','小','单','双','大单','小单','大双','小双'];
  const t = types[Math.floor(Math.random()*types.length)];
  const maxAmt = Math.min(50, Math.floor(p.pts));
  const amt = Math.floor(Math.random()*maxAmt)+1;
  if(amt<=0 || amt>p.pts) return;
  p.pts -= amt;
  r.fakeBets.push({name:p.name, type:t, amount:amt});
  const lv = Math.floor(Math.random()*10+1);
  pushMsg(room,{name:p.name, vip:'VIP'+lv, vipLevel:lv, content:`${t}:${amt}`, customer:false});
}, 2500);

function fetchOfficial(){
  const url='https://pc28.help/api/kj.json?nbr=1';
  httpsGetJson(url, (err, j)=>{
    if(err || !j) return;
    try{
      const latest = Array.isArray(j.data) ? j.data[0] : j;
      if(!latest) return;

      const issue = Number(latest.nbr || latest.issue || latest.qh || latest.expect || latest.period || 0);
      const parsed = parseOfficialItem(latest);
      if(!issue || !parsed) return;

      const r=rooms.official;
      const exists=r.history.find(h=>h.issue===issue);

      if(!exists && issue > r.lastOfficialIssue){
        r.lastOfficialIssue=issue;
        const result=parsed;
        r.history.unshift(result);
        if(r.history.length>5000) r.history.pop();
        r.currentIssue=issue+1;
        r.remain=r.period;
        r.endAt=Date.now()+r.period*1000;
        r.isClosed=false;
        saveData();

        settleRoom('official',result);

        io.emit('newIssue',{
          room:'official',
          currentIssue:r.currentIssue,
          remain:r.remain,
          endAt:r.endAt,
          result,
          history:r.history
        });
        io.emit('state',{
          room:'official',
          remain:r.remain,
          endAt:r.endAt,
          isClosed:r.isClosed,
          currentIssue:r.currentIssue
        });

        pushMsg('official',{
          name:'客服',
          vip:'VIP88',
          vipLevel:88,
          content:`第 ${issue} 期\n${resultHtml(result)}`,
          customer:true
        });
      } else if(!exists && r.history.length===0) {
        r.history.unshift(parsed);
        r.lastOfficialIssue=issue;
        r.currentIssue=issue+1;
        saveData();
      }
    }catch(e){
      console.log('official fetch parse error', e.message);
    }
  });
}

setInterval(fetchOfficial, 5000);
fetchOfficial();
fetchOfficialHistory();
setInterval(fetchOfficialHistory, 5*60*1000);

function settleRoom(room,result){
  const r=rooms[room];
  const bettorMap = {};

  for(const username in users){
    const p=users[username];
    if(!p.approved) continue;
    let winTotal=0;
    const list=(p.bets||[]).filter(b=>b.room===room && b.issue===result.issue);
    for(const bet of list){
      let win=false;
      if(bet.type==='特码') win=bet.num===result.sum;
      else win=checkWin(bet.type,result,0);
      if(win) winTotal+=bet.amount*rateOf(bet.type,bet.num);
    }
    if(winTotal>0) p.points+=winTotal;
    p.bets=(p.bets||[]).filter(b=>!(b.room===room && b.issue===result.issue));
    for(const rec of (p.records||[])){
      if(rec.room===room && rec.issue===result.issue && (!rec.settled || !rec.draw)){
        rec.settled=true;
        rec.win=winTotal;
        rec.draw=result;
        rec.dateKey=rec.dateKey||bjDateKey(0);
        break;
      }
    }
    const hadBet=(p.records||[]).some(rec=>rec.room===room && rec.issue===result.issue);
    if(hadBet) bettorMap[p.name]={name:p.name, pts:Math.floor(p.points)};
    emitPlayerUpdate(username);
  }

  for(const fb of r.fakeBets){
    const fp=fakePool.find(x=>x.name===fb.name);
    if(!fp) continue;
    if(checkWin(fb.type,result,0)) fp.pts += fb.amount*rateOf(fb.type);
    if(!bettorMap[fp.name]) bettorMap[fp.name]={name:fp.name, pts:Math.floor(fp.pts)};
    else bettorMap[fp.name].pts=Math.floor(fp.pts);
  }

  const rows=Object.values(bettorMap).sort((a,b)=>b.pts-a.pts);
  const lines=[];
  for(let i=0;i<rows.length;i+=2){
    const a=rows[i], b=rows[i+1];
    let line=`${a.name}:${String(Math.max(0,a.pts)).padStart(6,'0')}`;
    if(b) line+=` ${b.name}:${String(Math.max(0,b.pts)).padStart(6,'0')}`;
    lines.push(line);
  }
  const recent20=r.history.slice(0,20).map(h=>h.sum).join(' ');
  pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`近20期: ${recent20}`,customer:true});
  const bill=`第 ${result.issue} 账单信息：\n[只发送上期有下注的用户]\n====================\n${lines.join('\n')}\n====================`;
  pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:bill,customer:true});
  r.fakeBets=[];
  saveData();
}

setInterval(()=>{
  ['demo','official'].forEach(room=>{
    const r=rooms[room];
    if(!r.official) return;

    const remainNow = Math.max(0, Math.ceil((r.endAt - Date.now())/1000));
    r.remain = remainNow;

    if(r.remain===r.closeAt+15 && !r.isClosed){
      pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`距离封盘还剩${r.closeAt}秒`,customer:true});
    }
    if(r.remain<=r.closeAt && r.remain>0 && !r.isClosed){
      r.isClosed=true;
      io.emit('state',{room,remain:r.remain,endAt:r.endAt,isClosed:r.isClosed,currentIssue:r.currentIssue});
      pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:'已封盘无法下注',customer:true});
      const lines=[];
      for(const username in users){
        const p=users[username];
        if(!p.approved) continue;
        const list=(p.bets||[]).filter(b=>b.room===room && b.issue===r.currentIssue);
        if(list.length){
          const merged={};
          list.forEach(b=>{
            const key=b.type==='特码'?`${b.num}`:b.type;
            merged[key]=(merged[key]||0)+b.amount;
          });
          const txt=Object.keys(merged).map(k=>`${k}:${merged[k]}`).join(' ');
          lines.push(`${p.name}:[ ${txt} ]`);
        }
      }
      const fakeMap={};
      r.fakeBets.forEach(b=>{
        if(!fakeMap[b.name]) fakeMap[b.name]={items:{}};
        fakeMap[b.name].items[b.type]=(fakeMap[b.name].items[b.type]||0)+b.amount;
      });
      Object.keys(fakeMap).forEach(name=>{
        const f=fakeMap[name];
        const txt=Object.keys(f.items).map(k=>`${k}:${f.items[k]}`).join(' ');
        lines.push(`${name}:[ ${txt} ]`);
      });
      if(lines.length){
        const check=`第 ${r.currentIssue} 期下注核对：\n${lines.join('\n')}\n====================\n以上未列出的，表示未下注\n如封盘会提示封盘无效`;
        pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:check,customer:true});
      }
    }
    io.emit('tick',{room,remain:r.remain,endAt:r.endAt,isClosed:r.isClosed});
  });
},1000);

setInterval(()=>{
  const room='demo';
  const r=rooms[room];
  r.remain--;
  if(r.remain===30 && !r.isClosed){
    pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:'距离封盘还剩30秒',customer:true});
  }
  if(r.remain<=r.closeAt && r.remain>0 && !r.isClosed){
    r.isClosed=true;
    io.emit('state',{room,remain:r.remain,endAt:r.endAt,isClosed:r.isClosed,currentIssue:r.currentIssue});
    pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:'已封盘无法下注',customer:true});
    const lines=[];
    for(const username in users){
      const p=users[username];
      if(!p.approved) continue;
      const list=(p.bets||[]).filter(b=>b.room===room && b.issue===r.currentIssue);
      if(list.length){
        const merged={};
        list.forEach(b=>{
          const key=b.type==='特码'?`${b.num}`:b.type;
          merged[key]=(merged[key]||0)+b.amount;
        });
        const txt=Object.keys(merged).map(k=>`${k}:${merged[k]}`).join(' ');
        lines.push(`${p.name}:[ ${txt} ]`);
      }
    }
    const fakeMap={};
    r.fakeBets.forEach(b=>{
      if(!fakeMap[b.name]) fakeMap[b.name]={items:{}};
      fakeMap[b.name].items[b.type]=(fakeMap[b.name].items[b.type]||0)+b.amount;
    });
    Object.keys(fakeMap).forEach(name=>{
      const f=fakeMap[name];
      const txt=Object.keys(f.items).map(k=>`${k}:${f.items[k]}`).join(' ');
      lines.push(`${name}:[ ${txt} ]`);
    });
    if(lines.length){
      const check=`第 ${r.currentIssue} 期下注核对：\n${lines.join('\n')}\n====================\n以上未列出的，表示未下注\n如封盘会提示封盘无效`;
      pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:check,customer:true});
    }
  }
  if(r.remain<=0){
    let result;
    if(r.forcedResult){
      const fr=r.forcedResult;
      r.forcedResult=null;
      result=makeIssueFromBalls(r.currentIssue, fr.a, fr.b, fr.c);
    }else{
      result=makeRandomIssue(r.currentIssue);
    }
    r.history.unshift(result);
    if(r.history.length>200) r.history.pop();
    settleRoom(room,result);
    r.currentIssue++;
    r.remain=r.period;
    r.endAt=Date.now()+r.period*1000;
    r.isClosed=false;
    io.emit('newIssue',{room,currentIssue:r.currentIssue,remain:r.remain,endAt:r.endAt,result,history:r.history});
    io.emit('state',{room,remain:r.remain,endAt:r.endAt,isClosed:r.isClosed,currentIssue:r.currentIssue});
    pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`第 ${result.issue} 期\n${resultHtml(result)}`,customer:true});
    pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:'已开盘,可以进行下注',customer:true});
  } else {
    io.emit('tick',{room,remain:r.remain,endAt:r.endAt,isClosed:r.isClosed});
  }
},1000);

function addBetRecord(p, room, issue, type, num, amount){
  const dk=bjDateKey(0);
  const rec=(p.records||[]).find(r=>r.room===room && r.issue===issue);
  const label=type==='特码'?`${num}`:type;
  if(rec){
    const parts=rec.betText.split(' ');
    const idx=parts.findIndex(x=>x.startsWith(label+':'));
    if(idx>=0){ parts[idx]=`${label}:${parseFloat(parts[idx].split(':')[1])+amount}`; }
    else parts.push(`${label}:${amount}`);
    rec.betText=parts.join(' ');
    rec.total+=amount;
    rec.pointsAfter=p.points;
  }else{
    p.records=p.records||[];
    p.records.unshift({room,issue,time:bjTimeStr(),dateKey:dk,betText:`${label}:${amount}`,total:amount,pointsAfter:p.points,settled:false,win:0});
  }
}

io.on('connection', socket=>{
  socket.emit('initState',{
    demo:{currentIssue:rooms.demo.currentIssue,remain:rooms.demo.remain,endAt:rooms.demo.endAt,isClosed:rooms.demo.isClosed,history:rooms.demo.history},
    official:{currentIssue:rooms.official.currentIssue,remain:rooms.official.remain,endAt:rooms.official.endAt,isClosed:rooms.official.isClosed,history:rooms.official.history},
    chatLog:{demo:rooms.demo.chatLog,official:rooms.official.chatLog}
  });

  socket.on('register',(data)=>{
    const username=String(data.username||'').trim();
    const password=String(data.password||'');
    const name=String(data.name||username).slice(0,12);
    if(!username||!password) return socket.emit('authResult',{ok:false,msg:'账号密码不能为空'});
    if(users[username]) return socket.emit('authResult',{ok:false,msg:'账号已存在'});
    const id=Math.floor(10000+Math.random()*89999);
    users[username]={ username, password:hash(password), plainPassword:password, name, id, points:100, vip:'VIP1', approved:false, rechargeTotal:0, avatar:'', bets:[], records:[], giftClaimed:1 };
    pendingAuth.push({username,name,id,password});
    saveData();
    socket.emit('authResult',{ok:true,msg:'注册成功，等待后台审核通过后登录'});
    io.emit('adminUpdate',adminPayload());
  });

  socket.on('login',(data)=>{
    const username=String(data.username||'').trim();
    const password=String(data.password||'');
    const u=users[username];
    if(!u) return socket.emit('authResult',{ok:false,msg:'账号不存在'});
    if(u.password!==hash(password)) return socket.emit('authResult',{ok:false,msg:'密码错误'});
    if(!u.approved) return socket.emit('authResult',{ok:false,msg:'账号待后台审核通过'});
    sockets[socket.id]=username;
    socket.emit('authResult',{ok:true,msg:'登录成功'});
    socket.emit('playerUpdate',{points:u.points,records:u.records,player:publicUser(u)});
    pushMsg('demo',{name:'客服',vip:'VIP88',vipLevel:88,content:`欢迎 ${u.name}(ID:${u.id}) 进入房间`,customer:true});
  });

  socket.on('changeAvatar',(data)=>{
    const username=sockets[socket.id]; if(!username) return;
    const u=users[username];
    u.avatar=String(data.avatar||'').slice(0,500000);
    saveData();
    emitPlayerUpdate(username);
  });

  socket.on('claimGift',()=>{
    const username=sockets[socket.id]; if(!username) return;
    const u=users[username];
    const lv=vipLevel(u.vip);
    const claimed=u.giftClaimed||1;
    if(lv>claimed){
      const gift=(lv-1)*10;
      u.points+=gift;
      u.giftClaimed=lv;
      saveData();
      emitPlayerUpdate(username);
    }
  });

  socket.on('requestAction',(data)=>{
    const username=sockets[socket.id]; if(!username) return;
    const u=users[username];
    const room=data.room==='official'?'official':'demo';
    const type = data.type==='查分'?'查分':'回分';
    const amount = Number(data.amount);
    if(!amount || amount<=0) return;

    pushMsg(room,{
      name:u.name,
      vip:u.vip,
      vipLevel:vipLevel(u.vip),
      content:`${type==='查分'?'查':'回'}:${amount}`,
      customer:false,
      playerId:socket.id
    });

    const id=String(Date.now())+Math.random().toString(36).slice(2,6);
    pendingActions.push({id,username,name:u.name,type,amount,room});
    saveData();
    io.emit('adminUpdate',adminPayload());
  });

  socket.on('bet',(data)=>{
    const room=data.room==='official'?'official':'demo';
    const r=rooms[room];
    if(r.isClosed) return;
    const username=sockets[socket.id]; if(!username) return;
    const p=users[username];
    const amount=Number(data.amount);
    if(!amount||amount<=0||p.points<amount) return;
    p.points-=amount;
    p.bets=p.bets||[];
    p.bets.push({room,issue:r.currentIssue,type:data.type,num:data.num,amount});
    addBetRecord(p, room, r.currentIssue, data.type, data.num, amount);
    saveData();
    emitPlayerUpdate(username);
    const label=data.type==='特码'?`${data.num}:${amount}`:`${data.type}:${amount}`;
    pushMsg(room,{name:p.name,vip:p.vip,vipLevel:vipLevel(p.vip),content:label,customer:false,playerId:socket.id});
    realBetsLog.unshift({room,name:p.name,id:p.id,issue:r.currentIssue,type:data.type,num:data.num,amount,time:bjTimeStr()});
    if(realBetsLog.length>200) realBetsLog.pop();
    io.emit('adminUpdate',adminPayload());
  });

  socket.on('cancelBets',(data)=>{
    const username=sockets[socket.id]; if(!username) return;
    const u=users[username];
    const room=data.room==='official'?'official':'demo';
    const r=rooms[room];
    const issue=Number(data.issue)||r.currentIssue;
    const list=(u.bets||[]).filter(b=>b.room===room && b.issue===issue);
    if(!list.length) return;
    let refund=0;
    list.forEach(b=>{ refund+=b.amount; });
    u.bets=(u.bets||[]).filter(b=>!(b.room===room && b.issue===issue));
    u.points+=refund;
    u.records=(u.records||[]).filter(rec=>!(rec.room===room && rec.issue===issue));
    saveData();
    emitPlayerUpdate(username);
    pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`@${u.name},撤单成功，退回 ${refund} 积分`,customer:true});
  });

  socket.on('chat',(data)=>{
    const username=sockets[socket.id]; if(!username) return;
    const p=users[username];
    const room=data.room==='official'?'official':'demo';
    const text=typeof data==='string'?data:data.text;
    pushMsg(room,{name:p.name,vip:p.vip,vipLevel:vipLevel(p.vip),content:text,customer:false,playerId:socket.id});
  });

  socket.on('adminAuth',(data)=>{
    if(String(data.password||'')!==ADMIN_PASS) return socket.emit('adminResult',{ok:false});
    socket.emit('adminResult',{ok:true,...adminPayload()});
  });

  socket.on('adminApproveAuth',(data)=>{
    if(String(data.password||'')!==ADMIN_PASS) return;
    const u=users[data.username];
    if(u){ u.approved=true; }
    const i=pendingAuth.findIndex(x=>x.username===data.username);
    if(i>=0) pendingAuth.splice(i,1);
    saveData();
    socket.emit('adminResult',{ok:true,...adminPayload()});
    io.emit('adminUpdate',adminPayload());
  });

  socket.on('adminRejectAuth',(data)=>{
    if(String(data.password||'')!==ADMIN_PASS) return;
    const i=pendingAuth.findIndex(x=>x.username===data.username);
    if(i>=0) pendingAuth.splice(i,1);
    delete users[data.username];
    saveData();
    socket.emit('adminResult',{ok:true,...adminPayload()});
    io.emit('adminUpdate',adminPayload());
  });

  socket.on('adminAction',(data)=>{
    if(String(data.password||'')!==ADMIN_PASS) return;
    const idx=pendingActions.findIndex(a=>String(a.id)===String(data.id));
    if(idx>=0){
      const a=pendingActions[idx];
      const u=users[a.username];
      const room=a.room||'demo';
      if(u){
        if(a.type==='查分' && data.approve){
          u.points += a.amount;
          u.rechargeTotal = (u.rechargeTotal||0) + a.amount;
          u.vip = vipFromRecharge(u.rechargeTotal);
          pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`@${u.name},查分 ${a.amount} 成功`,customer:true});
        }else if(a.type==='回分' && data.approve){
          u.points = Math.max(0, u.points - a.amount);
          pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`@${u.name},回分 ${a.amount} 成功`,customer:true});
        }else{
          pushMsg(room,{name:'客服',vip:'VIP88',vipLevel:88,content:`@${u.name},${a.type} ${a.amount} 已拒绝`,customer:true});
        }
        emitPlayerUpdate(a.username);
      }
      pendingActions.splice(idx,1);
    }
    saveData();
    socket.emit('adminResult',{ok:true,...adminPayload()});
    io.emit('adminUpdate',adminPayload());
  });

  socket.on('adminSetResult',(data)=>{
    if(String(data.password||'')!==ADMIN_PASS) return;
    const a=Number(data.a), b=Number(data.b), c=Number(data.c);
    if([a,b,c].some(x=>Number.isNaN(x)||x<0||x>9)) return;
    rooms.demo.forcedResult={a,b,c};
  });

  socket.on('disconnect',()=>{ delete sockets[socket.id]; });
});

const PORT=process.env.PORT||8080;
server.listen(PORT,()=>console.log('Server on '+PORT));
