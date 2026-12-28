'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {Manager}=require('../src/manager');
const {Store}=require('../src/store');
const {RecoveryLedger}=require('../src/reliability');
const Health=require('../src/session-health');
const {savedState,transportReason}=require('../src/bedrock-repair');
const ID='22222222-2222-4222-8222-222222222222';
const SECOND='33333333-3333-4333-8333-333333333333';

class Client extends EventEmitter{
 constructor(){
  super();
  this.username='Test';
  this.sent=[];
  this.connection={connected:true,raknet:new EventEmitter()};
  // The native adapter consumes the disconnect before client.close emits.
  this.connection.raknet.on('disconnect',()=>this.close());
  this.serializer={createPacketBuffer:()=>Buffer.from([184,2,4,0])};
 }
 spawn(){
  this.emit('start_game',{runtime_entity_id:7n,dimension:0,player_position:{x:0,y:65.62,z:0}});
  this.emit('spawn');
 }
 queue(name,params){assert.ok(!this._closed);this.sent.push({name,params});}
 packets(name){return this.sent.filter(x=>x.name===name).map(x=>x.params);}
 incoming(name='network_stack_latency'){this.emit('packet',{data:{name}});}
 close(){if(this._closed)return;this._closed=true;this.emit('close');this.removeAllListeners();}
}
function setup(t,prepare=()=>{}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dm-repair-')),store=new Store(dir);
 const data=store.read();
 data.accounts=[ID,SECOND].map((id,i)=>({id,name:'Bot'+i,email:'test'+i+'@example.invalid',edition:'bedrock',viewDistance:12}));
 data.settings.bedrock={host:'example.invalid',port:19132,version:'1.26.60'};
 store.write(data);
 const clients=[],timers=[],ledger=new RecoveryLedger(dir);
 let clock=500000,lookups=0;
 const deps={
  recoveryLedger:ledger,now:()=>clock,
  blockRegistry:()=>{lookups++;return ()=>({name:'stone'});},
  createBedrock:opts=>{const c=new Client();c.options=opts;prepare(c);clients.push(c);return c;},
  schedule:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},
  cancel:o=>o.cancelled=true
 };
 let m=new Manager(store,deps);
 t.after(()=>{m.stopAll();fs.rmSync(dir,{recursive:true,force:true});});
 m.start(ID);
 const f={
  get m(){return m;},get c(){return m.sessions.get(ID).client;},get s(){return m.sessions.get(ID);},
  get lookups(){return lookups;},get stats(){return m.profile(m.account(ID)).stats;},
  clients,timers,store,ledger,advance:ms=>clock+=ms,
  lose(){f.advance(10000);f.c.connection.raknet.emit('disconnect',{reason:'ID_CONNECTION_LOST'});},
  retry(){const timer=f.s.timer;assert.ok(timer&&!timer.cancelled);clock+=timer.ms;timer.fn();return f.c;},
  restart(){m.shutdown();m=new Manager(store,deps);m.restoreRetries();},
  inspect(){f.c.incoming();Health.inspect(m,f.s);}
 };
 return f;
}
const column=(x,z,more={})=>({x,z,dimension:0,sub_chunk_count:0,payload:Buffer.from([1,0,255,0]),...more});
const radius=c=>c.packets('request_chunk_radius').map(p=>p.chunk_radius);
const request='subchunk_request',ack='serverbound_loading_screen';

test('25 empty columns, movement and explicit request-mode columns cause no AFK requests or palette work',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t),c=f.c;
 c.spawn();
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)c.emit('level_chunk',column(x,z));
 c.emit('move_player',{runtime_id:7n,position:{x:1,y:66,z:1}});
 t.mock.timers.tick(10000);
 assert.equal(f.lookups,0);
 assert.deepEqual(c.sent.map(p=>p.name),['request_chunk_radius']);
 f.s.worldView.snapshot(0,16);t.mock.timers.tick(2000);
 assert.equal(c.packets(request).length,0);
 assert.equal(f.lookups,1);
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)c.emit('level_chunk',column(x,z,{highest_subchunk_count:18}));
 t.mock.timers.tick(10000);
 assert.equal(c.packets(request).length,0);
 f.s.worldView.snapshot(0,32);t.mock.timers.tick(1);
 const batch=c.packets(request);
 assert.equal(batch.length,1);assert.equal(batch[0].requests.length,12);
 f.s.worldView.snapshot(0,32);t.mock.timers.tick(100);
 assert.equal(c.packets(request).length,1);
 f.m.stop(ID);t.mock.timers.tick(5000);assert.equal(c.packets(request).length,1);
});
test('two radius senders collapse to a single normalized request in either join order',t=>{
 const f=setup(t),first=f.c;
 first.queue('request_chunk_radius',{chunk_radius:10});first.spawn();
 assert.deepEqual(first.packets('request_chunk_radius'),[{chunk_radius:12,max_radius:12}]);
 f.m.stop(ID);f.m.start(ID);const second=f.c;
 second.spawn();f.advance(500);second.queue('request_chunk_radius',{chunk_radius:10});
 f.m.update(ID,{viewDistance:20});
 second.queue('request_chunk_radius',{chunk_radius:12});
 assert.deepEqual(radius(second),[12,20]);
 first.queue('request_chunk_radius',{});assert.deepEqual(radius(first),[12]);
});
test('ten-second silent failures preserve one retry chain, online time and Stop through the 30s ceiling',t=>{
 const f=setup(t);
 for(const [i,wait] of [5,10,15,20,25,30,30,30].entries()){
  const c=f.c;c.spawn();c.emit('spawn');
  c.incoming('level_chunk');c.emit('level_chunk',column(0,0));
  assert.equal(c.packets(ack).length,i===1?1:0);
  assert.deepEqual(radius(c),[12]);
  assert.ok(c.sent.every(p=>[ack,'request_chunk_radius'].includes(p.name)));
  f.lose();
  assert.equal(f.stats.runOnlineMs,10000*(i+1));
  assert.match(f.stats.lastDisconnect,/10\.0s online, RakNet connection lost, last packet level_chunk/);
  assert.match(f.stats.lastDisconnect,/chunks 1, viewer requests 0/);
  assert.equal(c.connection.raknet.listenerCount('disconnect'),1);
  c.emit('error',Error('late event'));c.emit('close');
  assert.equal(f.timers.length,i+1);assert.equal(f.s.timer.ms,wait*1000);
  const timer=f.s.timer;
  if(i<7)f.retry();else f.m.stop(ID);
  timer.fn();assert.equal(f.clients.length,Math.min(i+2,8));
 }
 assert.equal(f.m.sessions.size,0);assert.deepEqual(f.ledger.pending(),{});
 f.m.start(ID);f.c.spawn();assert.deepEqual(radius(f.c),[12]);assert.equal(f.stats.bedrockAutoFix,'');
});
function afterShortCloses(f){
 for(let i=0;i<2;i++){f.c.spawn();f.lose();f.retry();}
 f.c.spawn();assert.deepEqual(radius(f.c),[12]);
}
test('short closes keep the saved radius, even while waiting for stable inbound traffic',t=>{
 const f=setup(t);afterShortCloses(f);
 f.m.start(SECOND);const other=f.m.sessions.get(SECOND).client;other.spawn();
 assert.equal(f.m.account(ID).viewDistance,12);
 assert.doesNotMatch(f.stats.bedrockAutoFix,/temporary|chunk view/);
 f.advance(85000);f.inspect();f.advance(22000);Health.inspect(f.m,f.s);
 assert.equal(f.s.repairState.quick,2);assert.deepEqual(radius(f.c),[12]);
 f.inspect();assert.equal(f.stats.bedrockAutoFix,'');
 f.lose();assert.equal(f.s.timer.ms,5000);
 f.retry().spawn();f.advance(90000);f.inspect();assert.deepEqual(radius(f.c),[12]);
 f.advance(210000);f.inspect();assert.deepEqual(radius(f.c),[12]);
 assert.deepEqual(radius(other),[12]);
});
test('a user distance change wins immediately, and a small saved radius is never increased',t=>{
 const f=setup(t);afterShortCloses(f);
 f.m.update(ID,{viewDistance:16});f.advance(90000);f.inspect();assert.deepEqual(radius(f.c),[12,16]);
 f.m.update(ID,{viewDistance:4});
 for(let i=0;i<3;i++){f.lose();f.retry().spawn();assert.deepEqual(radius(f.c),[4]);}
});
test('a close just after terrain polling switches to passive viewer across restart until Stop',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t);f.c.spawn();
 const add=()=>f.c.emit('level_chunk',column(0,0,{highest_subchunk_count:18}));
 add();f.s.worldView.snapshot(0,16);t.mock.timers.tick(1);
 assert.equal(f.c.packets(request).length,1);
 f.lose();f.advance(2000);f.restart();
 assert.equal(f.s.timer.ms,3000);assert.equal(f.s.repairState.passive,true);
 f.retry().spawn();add();f.c.emit('level_chunk',column(1,0));
 const frame=f.s.worldView.snapshot(0,16);t.mock.timers.tick(5000);
 assert.ok(frame.passiveView&&frame.known>0);assert.equal(f.c.packets(request).length,0);
 assert.match(f.stats.bedrockAutoFix,/passive viewer/);
 f.m.stop(ID);f.m.start(ID);assert.equal(f.s.repairState.passive,false);
});
test('optional packet failures leave the online session usable and do not retry a broken codec',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t);f.c.spawn();f.lose();f.retry();
 f.c.serializer.createPacketBuffer=()=>{throw Error('test');};f.c.spawn();
 f.c.emit('level_chunk',column(0,0,{sub_chunk_count:-2}));f.s.worldView.snapshot(0,16);
 t.mock.timers.tick(50);
 assert.equal(f.s.status,'ONLINE');assert.equal(f.s.repairState.passive,true);
 assert.equal(f.s.repairState.ackFailed,true);assert.deepEqual(f.c.sent.map(p=>p.name),['request_chunk_radius']);
 f.lose();f.retry().spawn();assert.deepEqual(f.c.packets(ack),[]);
});
test('explicit kicks, maintenance, auth failures and pre-spawn network losses stay distinct from silent drops',t=>{
 const f=setup(t);
 f.c.close();assert.match(f.stats.lastDisconnect,/before spawn/);
 f.retry().emit('play_status',{status:'failed_client'});assert.equal(f.s.repairState.quick,0);
 f.retry().spawn();f.c.emit('disconnect',{message:'Server maintenance',reason:4});f.c.close();
 assert.match(f.stats.lastDisconnect,/Server maintenance/);assert.equal(f.s.repairState.quick,0);
 f.retry().spawn();f.c.emit('kick',{message:'Server restarting'});assert.match(f.stats.lastDisconnect,/Server restarting/);
 f.retry().spawn();f.m.stat(ID).maintenancePending=true;f.lose();
 assert.equal(f.s.repairState.quick,0);assert.equal(f.s.repairState.passive,false);
});
test('health observer catches broken sessions that never emitted close, without two timers',t=>{
 const f=setup(t);const c=f.c;c.spawn();f.advance(10000);c.connection.connected=false;
 Health.inspect(f.m,f.s);c.emit('close');Health.inspect(f.m,f.s);
 assert.equal(f.timers.length,1);assert.equal(f.s.repairState.quick,1);
 const next=f.retry();next.emit('spawn');assert.deepEqual(next.packets(ack),[]);
 next.emit('start_game',{runtime_entity_id:7n});assert.deepEqual(next.packets(ack),[{type:2}]);
});
test('transport observations and persisted settings reject untrusted fields',t=>{
 const f=setup(t);f.c.spawn();
 f.c.incoming('bad packet with secret');f.c.connection.raknet.emit('disconnect',{reason:'token=secret; ip=192.0.2.2'});
 assert.doesNotMatch(f.stats.lastDisconnect,/secret|192\.0/);
 assert.equal(transportReason({reason:22}),'code 22');
 assert.deepEqual(savedState({quick:500,passive:'yes',secret:true}),{quick:0,passive:false,ackFailed:false});
});
test('an explicit terrain violation disables optional requests, with one reconnect',t=>{
 const f=setup(t);f.c.spawn();f.s.repair.viewerRequest(3);
 f.c.emit('packet_violation_warning',{packet_id:175});
 assert.equal(f.s.repairState.passive,true);assert.equal(f.timers.length,1);
 assert.match(f.stats.lastDisconnect,/violation.*175/);
});
test('an incompatible loading acknowledgement is suppressed even when encoding returned bytes',t=>{
 const f=setup(t);f.c.spawn();f.lose();
 const c=f.retry();
 c.deserializer={parsePacketBuffer:()=>({data:{name:'unknown'}})};
 c.spawn();assert.equal(f.s.status,'ONLINE');assert.equal(f.s.repairState.ackFailed,true);
 assert.deepEqual(c.packets(ack),[]);
});
test('a protocol warning disables only the rejected recovery packet on the next connection',t=>{
 const f=setup(t);f.c.spawn();f.lose();
 const c=f.retry();
 c.deserializer={parsePacketBuffer:()=>({data:{name:ack,params:{type:2}}})};
 c.spawn();assert.deepEqual(c.packets(ack),[{type:2}]);
 c.emit('packet_violation_warning',{packet_id:312});
 f.retry().spawn();assert.deepEqual(f.c.packets(ack),[]);
 assert.equal(f.s.repairState.passive,false);
});
test('re-advertising a column preserves previously supplied sections without a duplicate burst',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t),c=f.c;c.spawn();
 const add=()=>c.emit('level_chunk',column(0,0,{highest_subchunk_count:18}));
 add();const w=f.s.worldView;w.snapshot(0,16);t.mock.timers.tick(1);
 const {origin,requests}=c.packets(request)[0];
 c.emit('subchunk',{origin,dimension:0,entries:requests.map(o=>({dx:o.x,dy:o.y,dz:o.z,result:6}))});
 const known=w.snapshot(0,16).known;assert.ok(known>0);
 add();assert.equal(w.snapshot(0,16).known,known);
 t.mock.timers.tick(1000);assert.equal(c.packets(request).length,1);
});

test('chat still arriving during ignored /home and /settings repairs only the affected account',t=>{
 const f=setup(t);f.c.spawn();f.m.start(SECOND);const other=f.m.sessions.get(SECOND).client;other.spawn();
 const first=f.c;
 first.emit('text',{type:'system',message:'§r§fFinding random location'});
 f.advance(23000);f.m.send(ID,'/home 3');f.advance(43000);
 first.incoming('text');first.emit('text',{type:'system',message:'Another player was shot by a skull from Wither'});
 f.m.send(ID,'/home');f.advance(8000);f.m.send(ID,'/settings');f.advance(21000);
 first.emit('text',{source_name:'Other',message:'You have been teleported to your home.'});
 f.inspect();
 assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.s.timer.ms,5000);
 assert.match(f.stats.lastDisconnect,/unanswered commands/);assert.equal(f.timers.length,1);
 assert.equal(f.m.sessions.get(SECOND).client,other);assert.equal(other._closed,undefined);
 const retry=f.retry();retry.spawn();
 assert.deepEqual(retry.packets('command_request'),[]);assert.deepEqual(other.packets('command_request'),[]);
 f.m.send(ID,'/settings');f.advance(8000);f.m.send(ID,'/home');f.advance(25000);f.inspect();
 assert.equal(f.s.status,'ONLINE');assert.match(f.stats.commandStatus,/unconfirmed/);
});
test('only matching command output, menu replies and direct feedback settle a command watch',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/settings');f.advance(5000);f.m.send(ID,'/home');
 const [first,second]=c.packets('command_request');
 assert.equal(first.origin.uuid,second.origin.uuid);assert.notEqual(first.origin.request_id,second.origin.request_id);
 c.emit('command_output',{origin:{request_id:'different'},output:[]});assert.equal(f.s.commands.pending.length,2);
 c.emit('command_output',{origin:first.origin,output:[]});assert.equal(f.s.commands.pending.length,1);
 c.emit('modal_form_request',{form_id:10,data:'{"type":"form","title":"Homes","buttons":[]}'});
 assert.equal(f.s.commands.pending.length,0);assert.match(f.stats.commandStatus,/Menu received/);
 f.advance(30000);f.inspect();assert.equal(f.s.status,'ONLINE');
});
test('Bedrock acknowledges a server dimension change once per transition using this bot runtime ID',t=>{
 const f=setup(t),c=f.c;c.spawn();
 for(const id of [22,22,23])c.emit('change_dimension',{dimension:1,position:{x:1,y:60,z:3},loading_screen_id:id});
 assert.deepEqual(c.packets('player_action').map(p=>[p.action,p.runtime_entity_id]),[['dimension_change_ack',7n],['dimension_change_ack',7n]]);
 c.serializer.createPacketBuffer=()=>{throw Error('unsupported');};
 c.emit('change_dimension',{dimension:0,loading_screen_id:24});
 assert.equal(c.packets('player_action').length,2);assert.equal(f.s.status,'ONLINE');
});
test('silent /home 3 after a spawn teleport tries the ordered queue once, then a fresh connection resumes recovery',t=>{
 const f=setup(t);f.m.update(ID,{homeCommand:'/home 3'});const c=f.c,direct=[];c.write=(n,p)=>direct.push([n,p]);c.spawn();
 c.emit('move_player',{runtime_id:7n,mode:'teleport',position:{x:-800,y:68,z:30}});
 const home=f.s.homeTimer;f.advance(home.ms);home.fn();
 assert.equal(direct.length,1);assert.equal(c.packets('command_request').length,0);
 f.advance(60000);f.inspect();assert.equal(c.packets('command_request').length,1);
 assert.equal(c.packets('command_request')[0].command,'/home 3');
 f.advance(21000);f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');
 const next=f.retry();next.spawn();const queued=f.s.homeTimer;assert.equal(queued.ms,94000);f.advance(queued.ms);next.incoming();queued.fn();
 next.emit('move_player',{runtime_id:7n,mode:'teleport',position:{x:100,y:68,z:30}});
 assert.equal(f.stats.homePhase,'done');assert.equal(next.packets('command_request').length,1);
 assert.equal(next.packets('text').length,0);f.advance(65000);f.inspect();assert.equal(f.s.status,'ONLINE');
});
test('manual payment and general chat never generate retries, extra commands or a forced reconnect',t=>{
 const f=setup(t);f.c.spawn();f.m.send(ID,'/pay User 1');f.advance(6000);f.m.send(ID,'/pay User 2');
 f.m.send(ID,'hello');f.advance(60000);f.inspect();assert.equal(f.s.status,'ONLINE');
 assert.equal(f.c.packets('command_request').length,2);assert.equal(f.c.packets('text').length,1);
});
test('Bedrock viewer asks for 16 chunks once, restores 12 and can still request 16 after short connections',t=>{
 const f=setup(t);f.c.spawn();f.c.emit('level_chunk',column(0,0));
 f.m.playerView(ID,256);f.m.playerView(ID,256);assert.deepEqual(radius(f.c),[12,16]);
 assert.equal(f.m.account(ID).viewDistance,12);f.advance(15000);f.inspect();
 assert.deepEqual(radius(f.c),[12,16,12]);
 f.m.stop(ID);f.m.start(ID);afterShortCloses(f);f.c.emit('level_chunk',column(0,0));
 f.m.playerView(ID,256);assert.deepEqual(radius(f.c),[12,16]);
});
test('a saved menu command stops verification when a server menu arrives, even if closed before the next check',t=>{
 const f=setup(t);f.m.update(ID,{homeCommand:'/home'});f.c.spawn();
 const timer=f.s.homeTimer;f.advance(timer.ms);timer.fn();
 f.c.emit('modal_form_request',{form_id:10,data:'{"type":"form","title":"Homes","buttons":[]}'});
 assert.equal(f.stats.homePhase,'menu');f.s.gameForm=null;
 f.advance(40000);f.inspect();assert.equal(f.c.packets('command_request').length,1);
});
test('a manual command at the retry deadline takes precedence over the old scheduled route',t=>{
 const f=setup(t);f.m.update(ID,{homeCommand:'/home 3'});f.c.spawn();
 const timer=f.s.homeTimer;f.advance(timer.ms);timer.fn();f.advance(30000);
 f.m.send(ID,'/home farm');f.advance(20000);f.inspect();
 assert.equal(f.s.status,'ONLINE');assert.deepEqual(f.c.packets('command_request').map(p=>p.command),['/home 3','/home farm']);
});

test('10,000 death notices do not evict a command, trigger maintenance, or hide replies',t=>{
 const f=setup(t),c=f.c;c.spawn();
 f.m.send(ID,'/settings');
 const lines=['§r.Piper36455 withered away','§rSomebody was shot by a skull from Wither',
  '§rJay fell from a high place','EdgyKibbles3403 withered away whilst fighting Wither',
  '.dreadpirate8886 tried to swim in lava','Maintenance drowned','§r.Jacefnx drowned'];
 for(let i=0;i<10000;i++){
  c.incoming('text');c.emit('text',{type:'system',message:lines[i%lines.length]});
 }
 assert.equal(f.s.home.noticeUntil,-1);
 assert.equal(f.stats.hiddenDeaths,10000);assert.equal(f.m.chats.get(ID).length,1);
 c.emit('text',{type:'system',message:'§r.Test drowned'});
 c.emit('text',{type:'chat',source_name:'Other',message:'Someone drowned'});
 c.emit('text',{type:'system',message:'§r§fYou earned a shard for playing'});
 assert.deepEqual(f.m.chats.get(ID).map(m=>m.message),['/settings','.Test drowned','Other: Someone drowned','You earned a shard for playing']);
 c.emit('modal_form_request',{form_id:2,data:'{"type":"form","title":"Settings","buttons":[]}'});
 assert.equal(f.m.liveMenu(ID).gameMenu.title,'Settings');f.advance(30000);f.inspect();
 assert.equal(c.packets('command_request').length,1);
});
test('a single unanswered settings opener gets one retry and then only that profile reconnects',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.start(SECOND);const peer=f.m.sessions.get(SECOND).client;peer.spawn();
 f.m.send(ID,'/settings');f.advance(19000);f.inspect();assert.equal(c.packets('command_request').length,1);
 f.advance(1000);f.inspect();f.inspect();
 const [a,b]=c.packets('command_request');assert.equal(b.command,'/settings');assert.notEqual(a.origin.request_id,b.origin.request_id);
 f.advance(21000);f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.timers.length,1);
 assert.equal(f.m.sessions.get(SECOND).client,peer);
 const newBot=f.retry();newBot.spawn();f.advance(30000);f.inspect();assert.equal(newBot.packets('command_request').length,0);
});
test('late original settings response suppresses further action and preserves a real form',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/settings');f.advance(21000);f.inspect();
 c.emit('command_output',{origin:c.packets('command_request')[0].origin,output:[]});
 c.emit('packet',{data:{name:'modal_form_request',params:{form_id:12,data:'{"title":"Settings","type":"form","buttons":[]}'}}});
 f.advance(30000);f.inspect();assert.equal(f.s.status,'ONLINE');assert.equal(f.s.gameForm.title,'Settings');
 assert.equal(c.packets('command_request').length,2);
});
test('declines, maintenance, new user actions and Stop cancel the pending menu retry',t=>{
 for(const cause of ['You do not have permission','Please wait 40s','Server in maintenance','Stop','chat','/pay test 1']){
  const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/settings');
  if(cause==='Stop')f.m.stop(ID);
  else if(cause==='chat'||cause.startsWith('/'))f.m.send(ID,cause);
  else c.emit('text',{type:'system',message:cause});
  if(f.s){f.advance(25000);f.inspect();assert.equal(f.s.status,'ONLINE');}
  assert.equal(c.packets('command_request').filter(p=>p.command==='/settings').length,1);
 }
});
function transport(c){
 const batches=[];
 c.sendQ=[];c.sendIds=[];
 c.connection.sendReliable=(frame,immediate)=>{batches.push({frame,immediate});};
 c.sendMCPE=frame=>{try{c.connection.sendReliable(frame);}catch{/* pinned client swallows errors */}};
 c.write=(name,params)=>c.sendMCPE([{name,params}]);
 const queued=c.queue;
 c.queue=(name,params)=>{
  if(name==='request_chunk_radius')return queued.call(c,name,params);
  c.sendQ.push({name,params});c.sendIds.push(name);
 };
 c.onTick=()=>{const batch=c.sendQ;c.sendQ=[];c.sendIds=[];c.sendMCPE(batch);};
 return batches;
}
test('interactive batch preserves order, flushes immediately and restores normal background priority',t=>{
 const f=setup(t),c=f.c;c.spawn();const batches=transport(c),original=c.connection.sendReliable;
 c.queue('modal_form_response',{});c.queue('player_auth_input',{});
 assert.equal(f.m.send(ID,'/settings').transportObserved,true);
 assert.deepEqual(batches[0].frame.map(p=>p.name),['modal_form_response','player_auth_input','command_request']);
 assert.equal(batches[0].immediate,true);assert.equal(c.sendQ.length,0);
 assert.equal(f.m.send(ID,'hello').transportObserved,true);assert.equal(batches[1].frame[0].name,'text');
 assert.equal(c.connection.sendReliable,original);
 c.queue('network_stack_latency',{});c.onTick();assert.equal(batches[2].immediate,undefined);
});
test('a swallowed local send failure never appears as success or replays chat or payments',t=>{
 for(const input of ['/pay Someone 2','hello','/settings']){
  const f=setup(t),c=f.c;c.spawn();transport(c);
  c.connection.sendReliable=()=>{throw Error('hidden send failure');};
  assert.throws(()=>f.m.send(ID,input),/Delivery unknown/);
  assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.m.chats.has(ID),false);
  const next=f.retry();next.spawn();assert.equal(next.packets('command_request').length,0);
  assert.equal(next.packets('text').length,0);
 }
});
test('Bedrock 32 chunk request is independent of a 16 chunk viewer and an 8 chunk server report',t=>{
 const f=setup(t),c=f.c;c.spawn();
 f.m.update(ID,{viewDistance:32});c.emit('chunk_radius_update',{chunk_radius:8});
 c.emit('level_chunk',column(0,0));const frame=f.m.playerView(ID,256);
 assert.deepEqual(c.packets('request_chunk_radius').at(-1),{chunk_radius:32,max_radius:32});
 assert.equal(frame.sentView,32);assert.equal(frame.serverView,8);assert.equal(frame.far.range,256);
 f.advance(18000);f.inspect();assert.equal(f.s.wireView,32);
 f.m.stop(ID);f.m.start(ID);f.c.spawn();assert.deepEqual(radius(f.c),[32]);
});
test('Bedrock stationary input sends exact yaw, level pitch and zero movement and restores after teleport and reconnect',t=>{
 const f=setup(t),c=f.c;c.spawn();const head={yaw:45,pitch:0};
 assert.equal(c.packets('player_auth_input').length,0);
 assert.equal(f.m.update(ID,{head}).applied,true);
 f.s.inputController.step();const first=c.packets('player_auth_input')[0];
 assert.deepEqual([first.yaw,first.head_yaw,first.pitch],[45,45,0]);assert.deepEqual(first.move_vector,{x:0,z:0});
 c.emit('move_player',{runtime_id:7n,mode:'teleport',yaw:0,pitch:70,position:{x:100,y:60,z:0}});
 f.s.inputController.step();assert.equal(c.packets('player_auth_input').at(-1).position.x,100);assert.equal(f.s.worldView.pitch,0);
 assert.equal(f.s.worldView.yaw,45);f.lose();const next=f.retry();next.spawn();
 f.s.inputController.step();assert.equal(next.packets('player_auth_input')[0].yaw,45);
 assert.equal(f.m.account(SECOND).head,undefined);
 f.m.update(ID,{head:null});f.m.stop(ID);f.m.start(ID);f.c.spawn();
 assert.equal(f.c.packets('player_auth_input').length,0);
});

test('a stale maintenance announcement cannot silence Bedrock command repair five hours later',t=>{
 const f=setup(t);f.c.spawn();
 f.c.emit('text',{type:'system',message:'Server under maintenance'});
 f.advance(5*3600000);f.inspect();const first=f.c;
 f.m.send(ID,'/settings');f.advance(21000);f.inspect();
 assert.equal(first.packets('command_request').length,2);
 first.emit('text',{type:'system',message:'Other player earned a shard'});
 f.advance(21000);f.inspect();
 assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.s.timer.ms,5000);
 const c=f.retry();c.spawn();assert.equal(c.packets('command_request').length,0);
 f.m.send(ID,'/settings');c.emit('modal_form_request',{form_id:4,data:'{"type":"form","title":"Settings","buttons":[]}'});
 assert.equal(f.m.liveMenu(ID).gameMenu.title,'Settings');
});
test('a frozen outbound Bedrock queue triggers recovery even when inbound chat continues',t=>{
 const f=setup(t),c=f.c;c.spawn();c.sendQ=[Buffer.from([19])];f.inspect();
 f.advance(5000);c.incoming('text');f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');
 assert.match(f.stats.lastDisconnect,/queue stopped draining/);
});
test('manual menu commands are observed without replay and repair a silent profile',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/shop');f.advance(8000);f.m.send(ID,'/ah');
 f.advance(21000);f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');
 assert.deepEqual(c.packets('command_request').map(p=>p.command),['/shop','/ah']);
});
test('Bedrock AFK keeps 32 without an open viewer and counts loaded remote columns',t=>{
 const f=setup(t),c=f.c;f.m.update(ID,{viewDistance:32});c.spawn();
 for(const x of [-32,-31,0,1,32])c.emit('level_chunk',column(x,0,{sub_chunk_count:1,payload:Buffer.from([9,1,4,1,2])}));
 f.advance(20000);f.inspect();assert.deepEqual(radius(c),[32]);
 assert.equal(f.lookups,0);assert.deepEqual(f.stats.afkArea,{columns:5,ready:5,extent:32});
 c.viewDistance=8;f.advance(20000);f.inspect();assert.equal(c.viewDistance,32);assert.deepEqual(radius(c),[32,32]);
 c.emit('chunk_radius_update',{chunk_radius:16});
 f.advance(180000);f.inspect();assert.deepEqual(radius(c),[32,32]);
 assert.equal(f.m.profile(f.m.account(ID)).serverViewDistance,16);
 const frame=f.m.playerView(ID,512);assert.equal(frame.far.range,512);assert.equal(frame.far.extent,512);
 f.m.update(ID,{viewDistance:8});f.advance(20000);f.inspect();
 assert.equal(f.s.worldView.outer.size,0);assert.equal(f.s.worldView.outerBytes,0);
 assert.equal(radius(c).at(-1),8);
});
test('AFK at 32 requests only advertised sections within the server cap and respects passive mode',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:500000});
 const f=setup(t),c=f.c;f.m.update(ID,{viewDistance:32});c.spawn();
 for(const x of [1,16,32])c.emit('level_chunk',column(x,0,{highest_subchunk_count:20}));
 c.emit('chunk_radius_update',{chunk_radius:16});
 f.advance(15000);f.inspect();t.mock.timers.tick(1);
 const batch=c.packets(request);assert.equal(batch.length,1);
 assert.ok(batch[0].requests.every(p=>p.x<=16));assert.ok(batch[0].requests.some(p=>p.x===16));
 c.emit('chunk_radius_update',{chunk_radius:32});
 f.advance(5000);t.mock.timers.tick(5000);f.inspect();t.mock.timers.tick(1);
 assert.ok(c.packets(request).at(-1).requests.some(p=>p.x===32));
 f.s.repair.pauseViewer('testing');const count=c.packets(request).length;
 f.advance(12000);t.mock.timers.tick(12000);f.inspect();t.mock.timers.tick(12000);
 assert.equal(c.packets(request).length,count);assert.equal(f.lookups,0);
});

function peerClose(f){
 const c=f.c;
 f.advance(90000);f.inspect();f.advance(26800);c.incoming('move_entity_delta');f.advance(100);
 c.connection.raknet.emit('disconnect',{reason:21});
 c.emit('close');c.emit('error',Error('stale'));
}
test('116.9-second code 21 with active inbound packets keeps one retry chain and normal distance',t=>{
 const f=setup(t);f.m.update(ID,{viewDistance:32});
 f.m.start(SECOND);const peer=f.m.sessions.get(SECOND);peer.client.spawn();
 for(const [i,delay] of [5,10,15,20,25,30,30,30].entries()){
  if(i)f.retry();
  const c=f.c;c.spawn();c.emit('spawn');
  f.s.receivedChunks=216;
  assert.equal(c.packets(ack).length,i===1?1:0);
  assert.equal(c.packets('command_request').length,0);
  assert.equal(c.packets('player_auth_input').length,0);
  assert.deepEqual(radius(c),[32]);
  peerClose(f);
  assert.match(f.stats.lastDisconnect,/116\.9s online, RakNet code 21 \(peer closed\), last packet move_entity_delta, idle 0\.1s, chunks 216, viewer requests 0/);
  assert.equal(f.stats.runOnlineMs,116900*(i+1));
  assert.equal(f.s.repairState.passive,false);assert.equal(f.s.repairState.quick,0);
  assert.equal(f.s.timer.ms,delay*1000);assert.equal(f.timers.length,i+1);
  assert.equal(peer.status,'ONLINE');assert.equal(peer.repairState.peer,undefined);
 }
 const last=f.s.timer;
 f.m.stop(ID);last.fn();assert.ok(!f.s);
 f.m.start(ID);f.c.spawn();assert.equal(f.s.repairState.peer,undefined);
});
test('peer retry survives worker restart and clears after five minutes of healthy traffic',t=>{
 const f=setup(t);f.c.spawn();peerClose(f);f.restart();
 assert.equal(f.s.repairState.peer,1);assert.equal(f.s.timer.ms,5000);
 f.retry().spawn();assert.equal(f.c.packets(ack).length,1);
 peerClose(f);assert.equal(f.s.timer.ms,10000);
 f.retry().spawn();f.advance(299999);f.inspect();assert.equal(f.s.repairState.peer,2);
 f.advance(1);f.inspect();assert.equal(f.s.repairState.peer,undefined);
 assert.equal(f.ledger.pending()[ID].bedrockRepair.peer,undefined);
 f.c.connection.raknet.emit('disconnect',{reason:21});assert.equal(f.s.timer.ms,5000);
});
test('code 21 does not override explicit server reasons or diagnose maintenance as a transport fault',t=>{
 const f=setup(t);f.c.spawn();f.c.emit('disconnect',{message:'Service restarting'});peerClose(f);
 assert.match(f.stats.lastDisconnect,/Service restarting/);assert.equal(f.s.repairState.peer,undefined);
 f.retry().spawn();f.m.stat(ID).maintenancePending=true;peerClose(f);
 assert.equal(f.s.repairState.peer,undefined);assert.equal(f.s.timer.ms,5000);
 assert.equal(savedState({peer:9999}).peer,undefined);
});
function echoClient(c){
 c.batches=transport(c);
 // Exactly the 3.61.0 createClient response, installed before the manager.
 c.on('network_stack_latency',p=>{
  if(p.needs_response)c.queue('network_stack_latency',{timestamp:p.timestamp,needs_response:false});
 });
 c.challenge=p=>{
  c.emit('packet',{data:{name:'network_stack_latency',params:p}});
  c.emit('network_stack_latency',p);
 };
}
test('server latency replies flush immediately once with original 64-bit timestamp and ordered batch',t=>{
 const f=setup(t,echoClient),c=f.c;c.spawn();c.batches.length=0;
 c.queue('player_action',{action:'dimension_change_ack'});
 const timestamp=9007199254740993n;
 c.challenge({timestamp,needs_response:0});assert.equal(c.batches.length,0);
 c.challenge({timestamp,needs_response:1});
 assert.deepEqual(c.batches,[{immediate:true,frame:[
  {name:'player_action',params:{action:'dimension_change_ack'}},
  {name:'network_stack_latency',params:{timestamp,needs_response:false}}
 ]}]);assert.equal(c.sendQ.length,0);
 for(let i=0;i<200;i++)c.challenge({timestamp:timestamp+BigInt(i),needs_response:true});
 assert.equal(c.batches.length,201);
 peerClose(f);assert.match(f.stats.lastDisconnect,/latency replies queued 201\/201/);
 assert.doesNotMatch(f.stats.lastDisconnect,/9007199254740993/);
});
test('a rejected latency reply retires only its owner and never escapes a network callback',t=>{
 const f=setup(t,echoClient),c=f.c;c.spawn();f.m.start(SECOND);f.m.sessions.get(SECOND).client.spawn();
 c.connection.sendReliable=()=>{throw Error('native failure');};
 assert.doesNotThrow(()=>c.challenge({timestamp:37n,needs_response:1}));
 assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.timers.length,1);
 assert.equal(f.m.sessions.get(SECOND).status,'ONLINE');
 c.challenge({timestamp:40n,needs_response:1});assert.equal(f.timers.length,1);
});
const point={x:130,y:67,z:40},target={yaw:-80,pitch:0};
function turn(t){
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const f=setup(t);f.c.spawn();f.m.update(ID,{head:target});
 const move=(mode,yaw=65,pitch=-53,id=7n)=>f.c.emit('move_player',{runtime_id:id,mode,yaw,pitch,head_yaw:yaw,position:point});
 const turns=()=>f.c.packets('player_auth_input');
 return {f,move,turns};
}
test('Bedrock /home via a menu confirms with one teleport flag at the landing and handles late overrides',async t=>{
 const {f,move,turns}=turn(t),c=f.c;
 f.m.send(ID,'/home');
 c.emit('modal_form_request',{form_id:1,data:'{"type":"form","buttons":[{"text":"Farm"}]}'});
 await f.m.gameMenu(ID,{...f.m.liveMenu(ID).gameMenu,action:'click',index:0});
 t.mock.timers.tick(5000);move(2);t.mock.timers.tick(50);
 assert.ok(turns().at(-1).input_data.includes('handled_teleport'));
 move('normal',15,80);t.mock.timers.tick(350);
 assert.deepEqual(turns().map(p=>[p.yaw,p.pitch,p.head_yaw]),Array(108).fill([-80,0,-80]));
 assert.deepEqual(turns().at(-1).position,point);
 assert.equal(turns().filter(x=>x.input_data.includes('handled_teleport')).length,1);
 t.mock.timers.tick(5000);move('normal',45,-80);t.mock.timers.tick(350);
 assert.equal(turns().length,215);assert.deepEqual(f.m.profile(f.m.account(ID)).currentHead,target);
 assert.deepEqual(c.packets('command_request').map(p=>p.command),['/home']);
 assert.equal(c.packets('modal_form_response').length,1);
});
test('stationary input follows a late prediction correction and ignores vehicle and other player packets',t=>{
 const {f,move,turns}=turn(t);
 move('rotation',5,21,99n);
 f.c.emit('correct_player_move_prediction',{prediction_type:'vehicle',position:point,rotation:{x:75,z:90}});
 t.mock.timers.tick(350);assert.equal(turns().length,7);
 f.c.emit('correct_player_move_prediction',{prediction_type:'player',position:point,rotation:{x:75,z:90}});
 t.mock.timers.tick(350);
 assert.equal(turns().length,14);assert.deepEqual(turns().at(-1).position,point);
 assert.deepEqual(f.m.profile(f.m.account(ID)).currentHead,target);
 move('rotation',-80,0);
 f.c.emit('move_player',{runtime_id:7n,mode:'normal',yaw:-80,head_yaw:50,pitch:0,position:point});
 t.mock.timers.tick(350);assert.equal(turns().at(-1).head_yaw,-80);assert.equal(turns().length,21);
});
test('matching rotations keep one clock, bursts coalesce, clearing, replacement and Stop invalidate delayed turns',t=>{
 const {f,move,turns}=turn(t);
 for(let i=0;i<50;i++)move('normal',-80,0);
 t.mock.timers.tick(10000);assert.equal(turns().length,200);
 for(let i=0;i<50;i++)move('normal',-20,25);
 t.mock.timers.tick(350);assert.equal(turns().length,207);
 move('teleport');f.m.update(ID,{head:{yaw:100,pitch:20}});
 t.mock.timers.tick(8000);assert.equal(turns().length,367);assert.equal(turns().at(-1).pitch,20);
 move('teleport');f.m.update(ID,{head:null});
 t.mock.timers.tick(4000);assert.equal(turns().length,447);
 f.m.update(ID,{head:target});move('reset');const c=f.c;
 f.m.stop(ID);t.mock.timers.tick(5000);assert.equal(c.packets('player_auth_input').length,447);
});
test('a server teleport with no saved head sends just one teleport acknowledgement',t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const f=setup(t),c=f.c;c.spawn();
 for(const [runtime_id,mode] of [[88n,2],[7n,0],[7n,2],[7n,3]])
  c.emit('move_player',{runtime_id,mode,position:point,pitch:20,yaw:10,head_yaw:11});
 t.mock.timers.tick(10000);const packets=c.packets('player_auth_input');assert.equal(packets.length,200);assert.equal(packets.filter(x=>x.input_data.includes('handled_teleport')).length,1);
 assert.deepEqual(packets[0].input_data,['handled_teleport']);
 assert.deepEqual(packets[0].position,point);assert.deepEqual(packets[0].move_vector,{x:0,z:0});
 assert.deepEqual([packets[0].yaw,packets[0].pitch,packets[0].head_yaw],[10,20,11]);
});
test('20 Hz Bedrock keeps sneak and saved head through a delayed home, with no added input loop',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=setup(t);f.m.stop(ID);f.m.update(ID,{bedrockInput:true,sneak:true,head:target,homeCommand:'/home 3'});
 f.m.start(ID);const c=f.c;c.spawn();f.advance(30000);f.s.homeTimer.fn();
 c.emit('move_player',{runtime_id:7n,mode:'teleport',position:point,pitch:85,yaw:-7});
 t.mock.timers.tick(50);
 c.emit('move_player',{runtime_id:7n,mode:'normal',position:point,pitch:-85,yaw:15});
 t.mock.timers.tick(1950);
 const packets=c.packets('player_auth_input');
 assert.equal(packets.length,40);assert.equal(packets.filter(p=>p.input_data.includes('handled_teleport')).length,1);
 assert.ok(packets.every(p=>p.yaw===target.yaw&&p.head_yaw===target.yaw&&p.pitch===0&&p.input_data.includes('sneaking')));
 assert.deepEqual(f.m.profile(f.m.account(ID)).currentHead,target);
 assert.deepEqual(c.packets('command_request').map(p=>p.command),['/home 3']);
});
test('Bedrock holds a pending turn while dead and follows the new saved value on a confirmed respawn',t=>{
 const {f,move,turns}=turn(t);
 move('teleport');f.c.emit('set_health',{health:0});
 f.m.update(ID,{head:{yaw:-50,pitch:12}});
 t.mock.timers.tick(3500);assert.equal(turns().length,0);
 f.c.emit('respawn',{runtime_entity_id:7n,state:1,position:point});t.mock.timers.tick(350);
 assert.equal(turns().length,0);
 f.c.emit('set_health',{health:20});t.mock.timers.tick(350);
 assert.equal(turns().length,7);
 assert.deepEqual([turns().at(-1).yaw,turns().at(-1).pitch],[-50,12]);
});
test('Bedrock acknowledges a pending pre-spawn teleport after spawn, with no follow-up command',t=>{
 const f=setup(t),c=f.c;
 c.emit('start_game',{runtime_entity_id:7n,player_position:{x:1,y:64,z:2}});
 c.emit('move_player',{runtime_id:7n,mode:'teleport',position:point,yaw:70,pitch:23});
 assert.equal(c.packets('player_auth_input').length,0);
 c.emit('spawn');c.emit('spawn');f.s.inputController.step();
 const turns=c.packets('player_auth_input');
 assert.equal(turns.length,1);assert.deepEqual(turns[0].position,point);
 assert.deepEqual(turns[0].input_data,['handled_teleport']);assert.equal(c.packets('command_request').length,0);
});
test('a teleport just before an older spawn timer gets a full settling delay and one matching confirmation',t=>{
 const {move,turns}=turn(t);
 t.mock.timers.tick(340);move(2);t.mock.timers.tick(10);
 assert.equal(turns().length,7);assert.ok(turns().at(-1).input_data.includes('handled_teleport'));
 t.mock.timers.tick(340);assert.equal(turns().length,13);
 assert.equal(turns().filter(p=>p.input_data.includes('handled_teleport')).length,1);
});

function activeClose(f,count=2342){
 const c=f.c;
 // End with the screenshot's final packet.
 let elapsed=0;
 for(let i=0;i<count;i++){
  const next=Math.floor(148300*i/count);f.advance(next-elapsed);elapsed=next;
  c.challenge({timestamp:9007199254740993n+BigInt(i),needs_response:1});
 }
 f.advance(148300-elapsed);
 f.s.receivedChunks=215;c.incoming('set_entity_data');f.advance(100);
 c.connection.raknet.emit('disconnect',{reason:21});
}
test('148.4s peer close with 2342 latency replies enables per-profile recovery, keeps all replies in order for ten minutes',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=setup(t,echoClient),c=f.c;c.spawn();activeClose(f);
 assert.match(f.stats.lastDisconnect,/148\.4s online, RakNet code 21 .*2342\/2342, last packet set_entity_data, idle 0\.1s, chunks 215, viewer requests 0/);
 assert.match(f.stats.lastDisconnect,/RakNet handoffs 2342.*stationary inputs 0/);
 assert.ok(f.s.repairState.combine);
 assert.equal(f.s.timer.ms,5000);assert.equal(f.timers.length,1);
 f.restart();const next=f.retry();next.spawn();
 assert.equal(f.m.profile(f.m.account(ID)).bedrockInput,true);assert.equal(f.m.account(ID).bedrockInput,undefined);
 assert.equal(f.s.repair.radius,f.s.savedRadius);assert.deepEqual(radius(next),[12]);
 f.m.start(SECOND);const other=f.m.sessions.get(SECOND);other.client.spawn();
 let id=0n;
 // Replay 2,342 requests over the same window followed by normal traffic.
 for(let i=0;i<12000;i++){
  if(i<2968&&i%10===0){
   for(let j=0;j<8&&id<2342n;j++)next.challenge({timestamp:++id,needs_response:1});
  }
  if(i%20===0){next.incoming();other.client.incoming();}
  f.advance(50);t.mock.timers.tick(50);
  if(next.sendQ.length)next.onTick();if(other.client.sendQ.length)other.client.onTick();
 }
 const all=next.batches.flatMap(x=>x.frame),echoes=all.filter(x=>x.name==='network_stack_latency');
 assert.equal(id,2342n);assert.equal(echoes.length,2342);
 assert.ok(echoes.every((x,i)=>x.params.timestamp===BigInt(i+1)&&x.params.needs_response===false));
 assert.equal(next.batches.filter(b=>b.frame.some(x=>x.name==='network_stack_latency')).length,293);
 const inputs=all.filter(x=>x.name==='player_auth_input');
 assert.equal(inputs.length,12000);
 assert.ok(inputs.every((x,i)=>x.params.tick===BigInt(i+1)&&!x.params.move_vector.x&&!x.params.move_vector.z));
 assert.ok(!all.some(x=>['command_request','text','modal_form_response'].includes(x.name)));
 assert.equal(f.s.status,'ONLINE');assert.equal(f.stats.inputRate,20);assert.equal(f.s.repairState.peer,undefined);
 assert.equal(other.inputController.state.tick,12000n);assert.equal(other.repair.link.combined,false);
 assert.equal(f.stats.runOnlineMs,748400);
 const total=next.batches.length;f.m.stop(ID);t.mock.timers.tick(2000);
 assert.equal(next.batches.length,total);assert.equal(f.s,undefined);
});
test('legacy disabled and unset profiles always start stationary input and keep sneak across reconnects',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=setup(t);f.m.stop(ID);const d=f.store.read();
 d.accounts[0].bedrockInput=false;d.accounts[0].sneak=true;f.store.write(d);
 f.m.start(ID);f.c.spawn();t.mock.timers.tick(1000);
 assert.equal(f.s.inputController.state.tick,20n);
 f.m.update(ID,{bedrockInput:false});assert.equal(f.m.account(ID).sneak,true);
 f.m.update(ID,{bedrockInput:null});assert.equal(f.m.profile(f.m.account(ID)).bedrockInput,true);
 f.lose();f.retry().spawn();t.mock.timers.tick(1000);
 assert.equal(f.s.inputController.state.tick,20n);
 assert.ok(f.c.packets('player_auth_input').every(p=>p.input_data.includes('sneaking')));
});
test('a rejected input retires one clock and starts a fresh clock on the next connection',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=setup(t);f.c.spawn();t.mock.timers.tick(50);
 const old=f.c;old.emit('packet_violation_warning',{packet_id:0x90});
 assert.equal(f.timers.length,1);
 const next=f.retry();next.spawn();t.mock.timers.tick(2000);
 assert.equal(f.s.inputController.state.tick,40n);
 assert.equal(old.packets('player_auth_input').length,1);
 assert.equal(next.packets('player_auth_input').length,40);
});
test('server input tick references accept only local, non-future, monotonically increasing ticks',t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const f=setup(t);f.m.stop(ID);f.m.update(ID,{bedrockInput:true});f.m.start(ID);const c=f.c;c.spawn();
 t.mock.timers.tick(500);
 const emit=(name,params)=>c.emit('packet',{data:{name,params}});
 emit('set_entity_data',{runtime_entity_id:8n,tick:9n});
 emit('move_player',{runtime_id:7n,tick:250n});
 emit('correct_player_move_prediction',{prediction_type:'vehicle',tick:4n});
 assert.equal(f.s.repair.link.lastTick,0n);
 emit('set_entity_data',{runtime_entity_id:7n,tick:8n});
 emit('update_attributes',{runtime_entity_id:7n,tick:6n});
 emit('move_player',{runtime_id:7n,tick:0n});
 assert.equal(f.s.repair.link.lastTick,8n);
 emit('correct_player_move_prediction',{prediction_type:'player',tick:9n});
 assert.equal(f.s.repair.link.lastTick,9n);
 c.connection.raknet.emit('disconnect',{reason:21});
 assert.match(f.stats.lastDisconnect,/stationary inputs 10.*server tick reference 9/);
});
test('the automatic batch timer never duplicates an interactive flush or writes to a retired client',t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const f=setup(t,echoClient);f.c.spawn();activeClose(f,30);
 const c=f.retry();c.spawn();
 for(let i=0;i<7;i++)c.challenge({timestamp:BigInt(i),needs_response:true});
 f.m.send(ID,'/home 3');t.mock.timers.tick(12);
 assert.equal(c.batches.length,1);assert.equal(c.batches[0].immediate,true);
 assert.deepEqual(c.batches[0].frame.slice(-8).map(x=>x.name),[...Array(7).fill('network_stack_latency'),'command_request']);
 c.challenge({timestamp:10n,needs_response:true});f.m.stop(ID);
 t.mock.timers.tick(20);assert.equal(c.batches.length,1);
});
test('detects a silent background adapter rejection while inbound traffic is still flowing',async t=>{
 const f=setup(t,c=>{echoClient(c);c.connection.sendReliable=()=>false;});const c=f.c;c.spawn();
 c.incoming('set_entity_data');c.queue('player_auth_input',{});c.onTick();
 await Promise.resolve();
 assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.timers.length,1);
 assert.match(f.stats.lastDisconnect,/rejected an outgoing batch/);
});
test('short bursts, maintenance and unmatched responses never activate adaptive input',t=>{
 for(const reason of ['few','maintenance','missed','message']){
  const f=setup(t,echoClient);f.c.spawn();
  if(reason==='maintenance')f.m.stat(ID).maintenancePending=true;
  if(reason==='missed')f.c.emit('packet',{data:{name:'network_stack_latency',params:{needs_response:1}}});
  if(reason==='message')f.c.emit('disconnect',{message:'Server offline'});
  activeClose(f,reason==='few'?10:40);
  assert.equal(f.s.repairState.combine,undefined);assert.equal(f.s.repairState.autoTicks,undefined);
 }
});

function activeProfile(t){
 const f=setup(t,echoClient);f.m.stop(ID);
 f.m.update(ID,{viewDistance:32,bedrockInput:true,sneak:true,head:{yaw:90,pitch:0}});
 f.m.start(ID);return f;
}
test('129.7s native close with 4075 handoffs and 2524 inputs switches only that profile to the shared queue',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=activeProfile(t),c=f.c;
 c.spawn();
 // One possible ordering consistent with the counters. Model 70 missing
 // input slots at a dimension change. The screenshot has no packet trace.
 c.emit('change_dimension',{dimension:1});
 f.advance(3500);t.mock.timers.tick(3500);
 c.emit('move_player',{runtime_id:7n,position:{x:1,y:65.62,z:1},on_ground:true});
 const challenge=(c,i)=>c.challenge({timestamp:9007199254740997n+BigInt(i),needs_response:1});
 for(let i=0;i<2524;i++){
  if(i<1551)challenge(c,i);
  f.advance(50);t.mock.timers.tick(50);
  if(i>=1551&&i<2000)challenge(c,i);
  if(c.sendQ.length)c.onTick();
 }
 c.emit('packet',{data:{name:'set_entity_data',params:{runtime_entity_id:7n,tick:1354n}}});
 f.s.receivedChunks=215;c.incoming('remove_entity');
 c.connection.raknet.emit('disconnect',{reason:21});
 assert.match(f.stats.lastDisconnect,/129\.7s online.*2000\/2000.*remove_entity, idle 0\.0s, chunks 215, viewer requests 0, RakNet handoffs 4075 .*stationary inputs 2524 .*server tick reference 1354/);
 assert.equal(f.s.repairState.paced,true);
 assert.equal(f.timers.length,1);assert.equal(f.s.timer.ms,5000);
 assert.match(f.stats.bedrockAutoFix,/next retry uses shared/);
 f.restart();
 const next=f.retry();next.spawn();
 assert.equal(next.options.batchingInterval,50);
 assert.deepEqual(radius(next),[32]);
 assert.match(f.stats.bedrockAutoFix,/shared 50 ms queue/);
 f.m.start(SECOND);const other=f.m.sessions.get(SECOND);other.client.spawn();
 assert.equal(other.client.options.batchingInterval,undefined);
 const loop=setInterval(()=>{if(next.sendQ.length)next.onTick();if(other.client.sendQ.length)other.client.onTick();},50);
 let sent=0;
 for(let i=0;i<2594;i++){
  if(Math.floor((i+1)*2000/2594)>sent)challenge(next,sent++);
  if(i%20===0){next.incoming();other.client.incoming();}
  f.advance(50);t.mock.timers.tick(50);
 }
 clearInterval(loop);
 const packets=next.batches.flatMap(b=>b.frame);
 const echoes=packets.filter(p=>p.name==='network_stack_latency'),inputs=packets.filter(p=>p.name==='player_auth_input');
 assert.equal(echoes.length,2000);
 assert.ok(echoes.every(({params:p},i)=>p.timestamp===9007199254740997n+BigInt(i)&&!p.needs_response));
 assert.equal(inputs.length,2594);
 assert.ok(inputs.every(({params:p},i)=>p.tick===BigInt(i+1)&&p.yaw===90&&p.pitch===0&&p.input_data.includes('sneaking')));
 assert.deepEqual(packets.filter(p=>!['player_auth_input','network_stack_latency'].includes(p.name)).map(p=>p.name),[ack]);
 assert.equal(next.batches.length,2594);
 assert.equal(f.stats.runOnlineMs,259400);assert.equal(f.s.status,'ONLINE');
 assert.equal(f.s.repair.link.corrections,0);
 assert.equal(other.status,'ONLINE');assert.equal(other.repairState.paced,undefined);
 f.m.stop(ID);t.mock.timers.tick(2000);assert.equal(next.batches.length,2594);
 f.m.start(ID);assert.equal(f.c.options.batchingInterval,undefined);
});
test('shared queue drains once for commands, on a latency deadline or after 16 entries, then falls back on a short close',t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const f=activeProfile(t);f.m.stop(ID);
 f.m.start(ID,7,5,{peer:6,combine:true});
 const c=f.c;c.spawn();assert.equal(c.options.batchingInterval,50);
 const challenge=()=>c.challenge({timestamp:9n,needs_response:1});
 challenge();t.mock.timers.tick(20);assert.equal(c.batches.length,0);
 f.m.send(ID,'/settings');
 assert.deepEqual(c.batches[0].frame.map(p=>p.name),['network_stack_latency','command_request']);
 c.emit('change_dimension',{dimension:1});t.mock.timers.tick(30);
 assert.equal(c.batches.length,1);
 challenge();t.mock.timers.tick(49);assert.equal(c.batches.length,1);t.mock.timers.tick(1);
 assert.equal(c.batches.length,2);
 for(let i=0;i<16;i++)challenge();
 assert.equal(c.batches[2].frame.length,16);
 assert.equal(c.batches[1].frame[0].params.action,'dimension_change_ack');
 assert.equal(c.batches[1].frame.length,2);
 f.lose();assert.ok(f.s.repairState.paceFailed);assert.equal(f.s.repairState.paced,undefined);
 const next=f.retry();assert.equal(next.options.batchingInterval,undefined);next.spawn();
 assert.ok(!f.s.inputController.lookOnly);
 assert.ok(!next.packets('command_request').length);
});
test('backoff caps at 30 seconds but actual peer-close count survives 6, 7, 8 and a restart',t=>{
 const f=setup(t);
 for(let i=1;i<=9;i++){
  if(i>1)f.retry();f.c.spawn();peerClose(f);
  assert.equal(f.s.timer.ms,Math.min(i,6)*5000);
  assert.match(f.stats.bedrockAutoFix,new RegExp('peer closes '+i+' · waiting'));
  if(i===7)f.restart();
 }
 f.retry().spawn();f.advance(300000);f.inspect();assert.equal(f.s.repairState.peerTotal,undefined);
 assert.doesNotMatch(f.stats.bedrockAutoFix,/peer closes/);
});
test('native close allows the last pending server kick through, never relaunches or writes twice',async t=>{
 const f=setup(t,c=>{
  const net=c.connection;
  c.handle=()=>{};
  net.onCloseConnection=()=>c.close();
  net.raknet.removeAllListeners('disconnect');
  net.raknet.on('disconnect',e=>{net.connected=false;net.onCloseConnection(e.reason);});
 });
 const c=f.c;c.spawn();f.advance(129700);
 process.nextTick(()=>{c.emit('disconnect',{message:'Server restarting'});c.emit('kick',{message:'Server restarting'});});
 c.connection.raknet.emit('disconnect',{reason:21});
 c.queue('network_stack_latency',{timestamp:3n,needs_response:false});
 await new Promise(r=>setImmediate(r));
 assert.match(f.stats.lastDisconnect,/Server restarting/);
 assert.equal(c.packets('network_stack_latency').length,0);
 assert.equal(f.s.repairState.peer,undefined);assert.equal(f.timers.length,1);
 const next=f.retry();next.spawn();f.advance(129700);
 next.connection.raknet.emit('disconnect',{reason:21});
 await new Promise(r=>setImmediate(r));
 assert.equal(f.s.repairState.peer,1);assert.equal(f.timers.length,2);
 const last=f.retry();last.spawn();last.connection.raknet.emit('disconnect',{reason:21});
 f.m.stop(ID);await new Promise(r=>setImmediate(r));assert.equal(f.s,undefined);assert.equal(f.timers.length,2);
});
test('dimension loading confirmations match the latest server screen including 0, once, after arrival only',t=>{
 const f=setup(t);const c=f.c;c.spawn();
 c.serializer.createPacketBuffer=({params})=>Buffer.from(JSON.stringify(params,(_,v)=>typeof v==='bigint'?String(v):v));
 c.deserializer={parsePacketBuffer:b=>{const params=JSON.parse(String(b));return {data:{name:params.action?'player_action':ack,params}};}};
 const change=id=>c.emit('change_dimension',{dimension:1,position:{x:-1,y:65,z:0},loading_screen_id:id});
 change(2);change(0);c.emit('level_chunk',column(-1,0));c.emit('level_chunk',column(4,0,{dimension:1}));
 c.emit('player_action',{runtime_entity_id:15n,action:'dimension_change_ack'});
 assert.deepEqual(c.packets(ack),[]);
 c.emit('level_chunk',column(-1,0,{dimension:1}));change(0);
 c.emit('play_status',{status:'player_spawn'});
 assert.deepEqual(c.packets(ack),[{type:2,loading_screen_id:0}]);
 change(0xffffffff);c.emit('player_action',{runtime_entity_id:7n,action:'dimension_change_ack'});
 assert.equal(c.packets(ack)[1].loading_screen_id,0xffffffff);
 change(undefined);c.emit('play_status',{status:'player_spawn'});
 change(-1);c.emit('play_status',{status:'player_spawn'});
 assert.equal(c.packets(ack).length,2);
 change(6);c.deserializer.parsePacketBuffer=()=>({data:{name:ack,params:{type:2}}});
 c.emit('play_status',{status:'player_spawn'});assert.equal(c.packets(ack).length,2);
 assert.equal(f.s.status,'ONLINE');assert.equal(f.s.repairState.ackFailed,true);
});

function worldLoadClose(f,t,{seconds=5,perSecond=200,event='remove_entity'}={}){
 const c=f.c;c.spawn();c.emit('chunk_radius_update',{chunk_radius:13});
 // Reproduce the timing of a peer close while a large farm sends continuous
 // world updates, keeping the 20 Hz clock active on every connection.
 let n=0;
 for(let step=0;step<2594;step++){
  if(step>=2594-20*seconds)for(let i=0;i<perSecond/20;i++){c.incoming(event);n++;}
  if(step%20===0)c.incoming();
  f.advance(50);t.mock.timers.tick(50);
  if(c.sendQ.length)c.onTick();
 }
 assert.equal(f.s.inputController.state.tick,2594n);
 assert.ok(n>=100);c.connection.raknet.emit('disconnect',{reason:21});
 assert.equal(f.s.status,'RECONNECT_WAIT');
}
test('sustained traffic, repeated peer closes and restart keep 32 requested with 20 Hz input',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=activeProfile(t);
 worldLoadClose(f,t);assert.match(f.stats.lastDisconnect,/world traffic peak/);
 assert.equal(f.retry().options.viewDistance,32);
 worldLoadClose(f,t,{event:'move_entity_delta'});f.restart();
 const next=f.retry();assert.equal(next.viewDistance,32);
 worldLoadClose(f,t,{event:'set_entity_data'});assert.deepEqual(radius(next),[32]);
 const last=f.retry();last.spawn();assert.deepEqual(radius(last),[32]);
 last.emit('chunk_radius_update',{chunk_radius:13});
 assert.equal(f.m.account(ID).viewDistance,32);
 assert.doesNotMatch(f.stats.bedrockAutoFix,/temporary|restoring|chunk view/);
 f.m.start(SECOND);const other=f.m.sessions.get(SECOND);other.client.spawn();
 assert.deepEqual(radius(other.client),[12]);
 f.advance(299999);f.inspect();assert.deepEqual(radius(last),[32]);
 f.advance(1);f.inspect();assert.deepEqual(radius(last),[32]);assert.equal(f.s.repairState.heavy,undefined);
 assert.equal(f.s.repair.radius,32);assert.equal(f.m.account(ID).viewDistance,32);
});
test('4.20 busy and quick retry history, code 22, 13 reported and 10.1 seconds idle never send the old 8',t=>{
 const f=setup(t);f.m.stop(ID);f.m.update(ID,{viewDistance:32});
 f.m.start(ID,4,3,{quick:4,heavy:3,longWait:true,peer:4,combine:true});
 for(let i=0;i<4;i++){
  const c=f.c;c.spawn();c.emit('chunk_radius_update',{chunk_radius:13});
  c.queue('request_chunk_radius',{chunk_radius:8,max_radius:8});
  assert.equal(c.options.viewDistance,32);assert.equal(c.viewDistance,32);
  assert.deepEqual(c.packets('request_chunk_radius'),[{chunk_radius:32,max_radius:32}]);
  assert.equal(f.m.profile(f.m.account(ID)).serverViewDistance,13);
  f.advance(i?9000:72800);c.incoming('move_entity_delta');f.advance(i?1000:10100);
  c.connection.raknet.emit('disconnect',{reason:22});
  assert.match(f.stats.lastDisconnect,/RakNet code 22/);
  if(!i)assert.match(f.stats.lastDisconnect,/idle 10.1s/);
  assert.equal(f.s.repairState.heavy,undefined);f.retry();
 }
});
test('isolated world bursts, chat floods and ordinary peer closes cannot trigger the busy-world cap',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=activeProfile(t);
 for(const config of [{seconds:1,perSecond:5000},{event:'text'},{event:'update_block'},{event:'text'}]){
  worldLoadClose(f,t,config);f.retry();assert.equal(f.c.viewDistance,32);
 }
 assert.equal(f.s.repairState.heavy,undefined);
});
test('93-second busy session handles 1354 challenges, preserves self and chunk state and keeps 32 through code 21',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const f=setup(t,c=>{
  echoClient(c);
  c.readPacket=b=>{
   if(b[0]===115)c.challenge({timestamp:b.readBigUInt64LE(1),needs_response:1});
   else if(b[0]===39)c.emit('packet',{data:{name:'set_entity_data',params:{runtime_entity_id:7n,tick:959n}}});
   else if(b[0]===58)c.emit('level_chunk',column(0,0));
   else assert.fail('unexpected decode '+b[0]);
  };
 });
 f.m.stop(ID);f.m.update(ID,{viewDistance:32,sneak:true,head:{yaw:90,pitch:0}});f.m.start(ID);
 const c=f.c;c.spawn();c.emit('chunk_radius_update',{chunk_radius:16});
 const other=Buffer.from([39,8,0,0,0,1]);
 let echoes=0;
 for(let i=1;i<=1860;i++){
  if(i%10===0)await new Promise(setImmediate);
  if(i<=214)c.readPacket(Buffer.from([58,0]));
  if(i===960)c.readPacket(Buffer.from([39,7,0,0,0,1]));
  if(i===1800)for(let n=0;n<211809;n++)c.readPacket(other);
  if(i%20===0)c.readPacket(other);
  if(Math.floor(i*1354/1860)>echoes){
   const challenge=Buffer.alloc(10);
   challenge[0]=115;challenge[9]=1;challenge.writeBigUInt64LE(9007199254740995n+BigInt(echoes++),1);
   c.readPacket(challenge);
  }
  f.advance(50);t.mock.timers.tick(50);if(c.sendQ.length)c.onTick();
 }
 assert.equal(f.s.repair.link.lastTick,959n);assert.equal(f.s.repair.echoes,1354);
 assert.equal(f.s.inputController.state.tick,1860n);assert.equal(f.s.serverView,16);
 assert.equal(f.s.repair.inbox.stats().light,211902);
 assert.equal(f.s.receivedChunks,214);assert.equal(f.s.wireView,32);
 assert.equal(f.s.repair.radius,32);
 const replies=c.batches.flatMap(x=>x.frame).filter(x=>x.name==='network_stack_latency');
 assert.equal(replies.length,1354);
 assert.ok(replies.every(({params},i)=>params.timestamp===9007199254740995n+BigInt(i)));
 c.connection.raknet.emit('disconnect',{reason:21});
 assert.match(f.stats.lastDisconnect,/93\.0s online.*1354\/1354.*214.*longest input gap 50ms.*top tracked set_entity_data/);
 assert.equal(f.timers.length,1);f.retry().spawn();assert.equal(f.s.wireView,32);
});
