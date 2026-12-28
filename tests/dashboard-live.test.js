'use strict';
// Run the shipped dashboard code against a small in-memory DOM and fake API.
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
class Element {
 constructor(tag,id){
  this.tag=tag;this.id=id;this.children=[];this.value='';this.dataset={};this.classList={add(){},toggle(){}};
  this.events={};this.open=false;
 }
 append(...items){this.children.push(...items);}
 get options(){return this.children;}
 setAttribute(key,val){this[key]=val;}
 addEventListener(key,fn){this.events[key]=fn;}
 replaceChildren(...items){this.children=items;}
 contains(){return false;}
 showModal(){this.open=true;}
 close(){this.open=false;this.events.close?.();}
 querySelectorAll(tag){return this.children.filter(n=>n.tag===tag);}
}
async function dashboard(){
 const dom=new Map([...html.matchAll(/<([a-z0-9]+) [^>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag,id)]));
 const get=id=>{assert.ok(dom.has(id),id+' missing in index');return dom.get(id);};
 get('filter').value='ALL';
 const document={getElementById:get,createElement:t=>new Element(t),createTextNode:t=>t,
  querySelectorAll:q=>q==='dialog[open]'?[...dom.values()].filter(n=>n.open):[],
  querySelector:()=>new Element('div')};
 const accounts=['java','bedrock'].map((edition,i)=>({id:'id'+i,edition,status:'ONLINE',name:'P'+i,email:'test@example.invalid',
  stats:{},signIn:{status:'SIGNED_IN'},gameMenu:null,reconnectLimit:-1,viewDistance:12}));
 const state={accounts,settings:{java:{},bedrock:{}},resources:{ramUsed:1,ramTotal:4,processRam:0},events:[]};
 const calls=[],menu={};
 let blocked=null;
 const fetch=async(route,opts)=>{
  const body=opts.body?JSON.parse(opts.body):{};
  if(opts.method==='POST')calls.push({route,body});
  let value={};
  if(route==='/api/vpn/add'){
   state.vpnInterfaces.push({name:'tun'+(body.slot-1),present:false});value={slot:body.slot};
  }
  if(route==='/api/vpn/admin')value={slots:state.vpnInterfaces.map((_,i)=>({slot:i+1,configured:false,state:'inactive'}))};
  if(route==='/api/state'){value=structuredClone(state);if(blocked)await blocked;}
  if(route.endsWith('/chat'))value=opts.method==='POST'?{status:'submitted',packet:'command_request'}:{messages:[]};
  if(route.endsWith('/menu')){
   const id=route.split('/')[3];
   if(opts.method==='POST')delete menu[id];
   value={status:'ONLINE',gameMenu:menu[id]||null};
  }
  return {ok:true,json:async()=>value};
 };
 const ctx=vm.createContext({document,window:{addEventListener(){}},fetch,setInterval(){},setTimeout,clearTimeout,AbortController});
 vm.runInContext(app,ctx);
 await new Promise(setImmediate);
 assert.equal(get('accounts').children.length,2);
 assert.equal(get('connection').textContent,'Connected');
 return {get,menu,calls,ctx,state,block:()=>{let resolve;blocked=new Promise(r=>resolve=r);return resolve;}};
}
test('selected chat opens the correct server form even while the full dashboard is waiting',async()=>{
 const {get,menu,calls,ctx,block}=await dashboard();
 ctx.openChat('id1');get('chatMessage').value='/home';
 const release=block(),slow=ctx.refresh();
 menu.id1={kind:'bedrock',title:'Farm',buttons:['Teleport'],token:'bedrock1'};
 await get('chatForm').events.submit({preventDefault(){}});
 await new Promise(setImmediate);
 assert.equal(get('gameMenuDialog').open,true);
 assert.equal(get('gameMenuTitle').textContent,'Farm');
 release();await slow;
 assert.equal(get('gameMenuTitle').textContent,'Farm');
 assert.equal(get('gameMenuDialog').open,true);
 await get('gameMenuItems').children[0].events.click();
 assert.equal(calls.length,2);
 assert.deepEqual(calls[0],{route:'/api/accounts/id1/chat',body:{message:'/home'}});
 assert.deepEqual(calls[1],{route:'/api/accounts/id1/menu',body:{token:'bedrock1',action:'click',index:0}});
 assert.equal(get('gameMenuDialog').open,false);
});
test('hiding one menu cannot suppress a replacement and the slot index is preserved',async()=>{
 const {get,menu,calls,ctx}=await dashboard();ctx.openChat('id0');
 const slots=Array.from({length:54},(_,index)=>index===53?{index,name:'Farm',count:1,item:'bed'}:{index});
 menu.id0={kind:'java',title:'Home',token:'old',rev:'r',slots};
 await ctx.pollMenu();ctx.hideGameMenu();await ctx.pollMenu();assert.equal(get('gameMenuDialog').open,false);
 menu.id0={...menu.id0,token:'new'};
 await ctx.pollMenu();assert.equal(get('gameMenuDialog').open,true);
 await get('gameMenuItems').children[53].events.click();
 assert.equal(calls.length,1);assert.equal(calls[0].body.index,53);assert.equal(calls[0].body.token,'new');
});
test('online this run shows accumulated time and maintenance feedback while the connection changes',async()=>{
 const {get,ctx}=await dashboard();
 vm.runInContext(`
 const firstCard=account('id0');
 firstCard.since=Date.now();
 Object.assign(firstCard.stats,{onlineMs:7200000,runOnlineMs:3600000,firstStartedAt:1,
  maintenancePending:true,recoveryStatus:'Maintenance active. Waiting to retry home.',homeNextAt:Date.now()+30000});
 render();`,ctx);
 const card=get('accounts').children[0];
 const time=card.children[3].children[2].children[1];
 assert.equal(time.textContent,'1h 0m 0s');
 const maintenance=card.children.find(e=>e.className==='maintenance-state');
 assert.equal(maintenance.hidden,false);assert.match(maintenance.textContent,/Maintenance active/);
 vm.runInContext("firstCard.status='RECONNECT_WAIT';firstCard.since=null;render()",ctx);
 assert.equal(time.textContent,'1h 0m 0s');
 vm.runInContext("firstCard.status='ONLINE';firstCard.stats.runOnlineMs+=5000;firstCard.stats.maintenancePending=false;render()",ctx);
 assert.equal(time.textContent,'1h 0m 5s');assert.equal(maintenance.hidden,true);
});
test('AutoFix appears only on the affected Bedrock card and clears after recovery',async()=>{
 const {get,ctx}=await dashboard();
 vm.runInContext("for(const a of state.accounts)a.stats.bedrockAutoFix='shared 50 ms queue';render()",ctx);
 const [java,bedrock]=get('accounts').children.map(card=>card.children.find(e=>e.className==='bedrock-repair'));
 assert.equal(java.hidden,true);assert.equal(bedrock.hidden,false);
 assert.match(bedrock.textContent,/Bedrock AutoFix.*shared 50 ms queue/);
 vm.runInContext("account('id1').stats.bedrockAutoFix='';render()",ctx);assert.equal(bedrock.hidden,true);
});

test('disconnect banner follows the live retry status, clears on recovery, and keeps Activity intact',async()=>{
 const {get,ctx}=await dashboard();
 vm.runInContext(`
 const king=account('id1');king.name='King bedrock';king.status='RECONNECT_WAIT';
 state.now=1000;king.retryAt=6000;
 state.events=[{id:king.id,kind:'disconnect',seq:42,time:999,message:'Bedrock connection closed (148.4s online, RakNet code 21 (peer closed), latency replies queued 2342/2342).'}];
 render();`,ctx);
 assert.match(get('notice').textContent,/King bedrock.*retry in 5s.*Peer closed/);
 assert.doesNotMatch(get('notice').textContent,/2342/);
 vm.runInContext("king.status='CONNECTING';render()",ctx);
 assert.match(get('notice').textContent,/reconnecting/);
 vm.runInContext("king.status='ONLINE';render()",ctx);
 assert.equal(get('notice').textContent,'King bedrock · back online');
 assert.match(get('waiting').textContent,/0 connecting/);
 vm.runInContext('state.now+=7000;render()',ctx);
 assert.equal(get('notice').textContent,'');
 assert.match(get('events').children[0].textContent,/2342\/2342/);
});
test('worker unavailability appears separately and manual notices stay visible',async()=>{
 const {get,ctx}=await dashboard();
 vm.runInContext(`
 account('id1').status='WORKER_UNAVAILABLE';
 state.events=[{id:'id1',kind:'disconnect',seq:1,time:1,message:'Closed'}];render();
 `,ctx);
 assert.match(get('waiting').textContent,/1 awaiting worker/);
 assert.match(get('notice').textContent,/waiting for the worker/);
 vm.runInContext("say('Preferences saved');account('id1').status='ONLINE';render()",ctx);
 assert.equal(get('notice').textContent,'Preferences saved');
});

test('add worker expands VPN cards and the existing account selection and opens the correct profile',async()=>{
 const {get,ctx,calls,state}=await dashboard();
 state.vpnInterfaces=Array.from({length:5},(_,i)=>({name:'tun'+i,present:false}));
 state.workerLimit=32;
 await ctx.refresh();assert.equal(get('addVpnWorker').hidden,false);
 get('vpnUploadForm').reset=()=>{};
 await get('addVpnWorker').events.click();
 assert.deepEqual(calls[0],{route:'/api/vpn/add',body:{slot:6}});
 assert.equal(get('vpnManageTitle').textContent,'OpenVPN 6');
 assert.equal(get('vpnSlots').children.length,6);
 const find=el=>el.tag==='select'?el:[...(el.children||[])].map(find).find(Boolean);
 const select=find(get('accounts').children[0]);
 assert.ok(select.options.some(x=>x.value==='6'));
 state.workerLimit=6;await ctx.refresh();assert.equal(get('addVpnWorker').hidden,true);
});
