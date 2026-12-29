const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.static(path.join(__dirname, 'public')));

let currentIssue = 3524700;
let remain = 90;
let isClosed = false;
let history = [];
const players = {};
const chatLog = [];

function randBall(){ return Math.floor(Math.random()*10); }
function colorForSum(sum){
  if(sum===13||sum===14) return 'grey';
  if(sum===12) return 'red';
  if([7,8,10].includes(sum)) return 'green';
  if([5,9,11,16,17].includes(sum)) return 'blue';
  return sum%2===0 ? 'red' : 'blue';
}
function makeIssue(issue){
  const a=randBall(), b=randBall(), c=randBall();
  const sum=a+b+c;
  const big=sum>=14, odd=sum%2===1;
  return {issue,a,b,c,sum,text:(big?'大':'小')+','+(odd?'单':'双'),color:colorForSum(sum),big,odd};
}
for(let i=0;i<15;i++) history.push(makeIssue(currentIssue-1-i));

function checkWin(type,res,num){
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

function settleIssue(result){
  for(const id in players){
    const p = players[id];
    let winTotal = 0;
    const list = p.bets.filter(b=>b.issue===result.issue);
    for(const bet of list){
      let win=false;
      if(bet.type==='特码') win = bet.num===result.sum;
      else win = checkWin(bet.type,result,0);
      if(win){
        let r=rateOf(bet.type,bet.num);
        if((result.sum===13||result.sum===14)&&['大','小','单','双'].includes(bet.type)) r=1.6;
        winTotal += bet.amount*r;
      }
    }
    if(winTotal>0) p.points += winTotal;
    p.bets = p.bets.filter(b=>b.issue!==result.issue);
    for(const r of p.records){
      if(r.issue===result.issue&&!r.settled){ r.settled=true; r.win=winTotal; r.draw=result; break; }
    }
    io.to(id).emit('playerUpdate',{points:p.points,records:p.records});
  }
}

setInterval(()=>{
  remain--;
  if(remain===30&&!isClosed) io.emit('serverMsg',{name:'客服',vip:'VIP88',content:'距离封盘还有三十秒',customer:true});
  if(remain<=10&&remain>0&&!isClosed){
    isClosed=true;
    io.emit('state',{remain,isClosed,currentIssue});
    io.emit('serverMsg',{name:'客服',vip:'VIP88',content:'已封盘,封盘线下下注无效!',customer:true});
  }
  if(remain<=0){
    const result = makeIssue(currentIssue);
    settleIssue(result);
    history.unshift(result);
    if(history.length>60) history.pop();

    currentIssue++;
    remain = 90;
    isClosed = false;

    io.emit('newIssue',{currentIssue,result,history});
    io.emit('state',{remain,isClosed,currentIssue});
    io.emit('serverMsg',{name:'客服',vip:'VIP88',content:'已开盘,可以进行下注',customer:true});
  } else {
    io.emit('tick',{remain,isClosed});
  }
},1000);

io.on('connection', socket=>{
  const id=socket.id;
  const names=['茶弥','晚露','旅团','柳生','盛夏','岛津','星尘','云卷','糖醋','月兔','别停','思念'];
  players[id]={
    name:names[Math.floor(Math.random()*names.length)]+Math.floor(Math.random()*90+10),
    points:100,
    vip:'VIP1',
    bets:[],
    records:[]
  };

  socket.emit('init',{
    currentIssue,remain,isClosed,history,
    player:players[id],chatLog
  });

  socket.on('bet',(data)=>{
    if(isClosed) return;
    const p=players[id];
    const amount=Number(data.amount);
    if(!amount||amount<=0||p.points<amount) return;
    p.points-=amount;
    p.bets.push({issue:currentIssue,type:data.type,num:data.num,amount});
    const exists=p.records.find(r=>r.issue===currentIssue);
    if(exists){
      exists.betText += ' '+data.type+':'+amount;
      exists.total += amount;
      exists.pointsAfter=p.points;
    }else{
      p.records.unshift({issue:currentIssue,time:new Date().toTimeString().slice(0,8),betText:data.type+':'+amount,total:amount,pointsAfter:p.points,settled:false,win:0});
    }
    socket.emit('playerUpdate',{points:p.points,records:p.records});
  });

  socket.on('chat',(text)=>{
    const p=players[id];
    const msg={name:p.name,vip:p.vip,content:text,customer:false};
    chatLog.push(msg); if(chatLog.length>100) chatLog.shift();
    io.emit('serverMsg',msg);
  });

  socket.on('disconnect',()=>{ delete players[id]; });
});

const PORT=process.env.PORT||3000;
server.listen(PORT,()=>console.log('Server on '+PORT));
