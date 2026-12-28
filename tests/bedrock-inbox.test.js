'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {attach}=require('../src/bedrock-inbox');
function packet(i,bytes=6){
 const b=Buffer.alloc(bytes);b[0]=0x12;b.writeUInt32LE(i,1);return b;
}
function fixture(){
 const c=new EventEmitter(),seen=[],tasks=new Set();
 let live=true,time=0;
 c.readPacket=buf=>seen.push(buf.readUInt32LE(1));
 const input=attach(c,()=>live,{clock:()=>time,schedule:fn=>{tasks.add(fn);return fn;},cancel:fn=>tasks.delete(fn)});
 const turn=()=>{const f=[...tasks][0];tasks.delete(f);f();};
 return {c,seen,input,tasks,turn,retire:()=>live=false,advance:n=>time+=n};
}
test('100,000 queued game packets preserve order, bound pending memory and yield for other work',()=>{
 const {c,seen,tasks,turn,input}=fixture();
 for(let i=0;i<100000;i++)c.readPacket(packet(i));
 assert.equal(tasks.size,1);assert.ok(seen.length<100000);
 const stats=input.stats();assert.equal(stats.received,100000);assert.equal(stats.peak,100000-768);
 assert.equal(seen.length,768);assert.equal(stats.bytes,stats.pending*6);
 while(tasks.size)turn();
 assert.equal(input.stats().drained,100000);assert.equal(input.stats().bytes,0);
 for(let i=0;i<100000;i++)assert.equal(seen[i],i);
});
test('slow listener yields without losing player packets and tracks delay separately from the network',()=>{
 const {c,seen,turn,advance,input}=fixture();
 for(let i=0;i<8;i++)c.readPacket(packet(1));advance(6);
 const p=packet(2);c.readPacket(p);p.fill(0);c.readPacket(packet(3));
 assert.deepEqual(seen,Array(8).fill(1));advance(16);turn();assert.deepEqual(seen.slice(8),[2,3]);
 assert.equal(input.stats().maxWaitMs,16);assert.equal(input.stats().rate,10);
 advance(1500);assert.equal(input.stats().rate,0);
});
test('read a terminal reason without draining queued gameplay and cancel all deferred callbacks on close or client replacement',()=>{
 for(const stop of ['close','retire','dispose']){
  const {c,seen,advance,input,tasks,turn,retire}=fixture();
  for(let i=0;i<8;i++)c.readPacket(packet(1));advance(5);c.readPacket(packet(2));const kick=packet(3);kick[0]=5;
  c.readPacket(kick);assert.deepEqual(seen.slice(8),[3]);turn();assert.deepEqual(seen.slice(8),[3,2]);
  for(let i=0;i<8;i++)c.readPacket(packet(3));
  advance(6);c.readPacket(packet(4));assert.equal(input.stats().pending,1);
  if(stop==='close')c.emit('close');else if(stop==='dispose')input.dispose();else retire();
  while(tasks.size)turn();
  c.readPacket(packet(5));assert.equal(seen.length,18);assert.ok(!seen.includes(4)&&!seen.includes(5));assert.equal(input.stats().bytes,0);
 }
});
test('a real second client gets a turn before an inbound burst finishes and no frame is reordered',async()=>{
 const c=new EventEmitter(),other=new EventEmitter();let n=0,second=0;
 c.readPacket=buf=>assert.equal(buf.readUInt32LE(1),n++);
 other.readPacket=()=>{second=n;};
 const a=attach(c,()=>true),b=attach(other,()=>true);
 for(let i=0;i<20000;i++)c.readPacket(packet(i));
 await new Promise(resolve=>setImmediate(()=>{other.readPacket(packet(0));resolve();}));
 assert.ok(second>0&&second<20000);
 while(a.stats().pending)await new Promise(setImmediate);
 assert.equal(n,20000);a.dispose();b.dispose();
});
test('a 1,875 ms delay and a full old queue never force synchronous catch-up',()=>{
 const {c,seen,advance,input,turn,tasks}=fixture();
 for(let i=0;i<33536;i++)c.readPacket(packet(i));
 assert.equal(input.stats().pending,32768);
 advance(1875);
 for(let i=33536;i<211809;i++)c.readPacket(packet(i));
 assert.equal(seen.length,768);
 turn();assert.equal(seen.length,1536);
 while(tasks.size)turn();
 assert.equal(seen.length,211809);assert.equal(input.stats().maxWaitMs,1875);
 for(let i=0;i<seen.length;i++)assert.equal(seen[i],i);
});
test('crossing both old packet and byte limits keeps a live client and drains in order',()=>{
 const c=new EventEmitter(),tasks=new Set();
 let delivered=0;
 c.close=()=>assert.fail('client was disconnected');
 c.readPacket=b=>assert.equal(b.readUInt32LE(1),delivered++);
 const rx=attach(c,()=>true,{clock:()=>0,schedule:fn=>{tasks.add(fn);return fn;},cancel:f=>tasks.delete(f)});
 const b=packet(0,264);
 for(let i=0;i<270000;i++){b.writeUInt32LE(i,1);c.readPacket(b);}
 assert.ok(rx.stats().pending>262144);assert.ok(rx.stats().bytes>64*1024*1024);
 while(tasks.size){const [fn]=tasks;tasks.delete(fn);fn();}
 assert.equal(delivered,270000);assert.equal(rx.stats().bytes,0);
 c.readPacket(packet(270000));assert.equal(delivered,270001);rx.dispose();
});
test('player metadata (including 64-bit IDs), split screen, uncertain IDs and actual listeners always reach the decoder',()=>{
 for(const version of require('../src/bedrock').SUPPORTED){
  const c=new EventEmitter(),seen=[];
  c.readPacket=b=>seen.push(b[0]);
  const rx=attach(c,()=>true,{version,entity:9007199254740993n,clock:()=>0});
  const self=[129,128,128,128,128,128,128,16];
  const other=[128,...self.slice(1)],tail=Array(18).fill(0);
  for(const id of [39,40,111]){
   c.readPacket(Buffer.from([id,...other,...tail]));
   c.readPacket(Buffer.from([id,...self,...tail]));
   c.readPacket(Buffer.from([id,0,...tail]));
   c.readPacket(Buffer.from([id,128,0,...tail]));
   c.readPacket(Buffer.from([id,255,255]));
   c.readPacket(Buffer.from([128+id,8,...other,...tail]));
  }
  assert.deepEqual(seen,[39,39,39,39,167,40,40,40,40,168,111,111,111,111,239]);
  c.on('move_entity_delta',()=>{});
  c.readPacket(Buffer.from([111,3,...tail]));
  c.emit('start_game',{runtime_entity_id:3n});
  c.readPacket(Buffer.from([39,3,...tail]));
  for(const id of [19,21,27,29,49,50,58,61,100,110,172])c.readPacket(Buffer.from([id,3,...tail]));
  assert.deepEqual(seen.slice(15),[111,39,19,21,27,29,49,50,58,61,100,110,172]);
  assert.equal(rx.stats().light,3);rx.dispose();
 }
});
test('an independent challenge bypasses a gameplay backlog exactly once and state remains ordered',()=>{
 const {c,seen,input,tasks,turn}=fixture();
 for(let i=0;i<40000;i++)c.readPacket(packet(i));
 const challenge=packet(999999,10);challenge[0]=115;c.readPacket(challenge);
 assert.equal(seen.pop(),999999);assert.equal(input.stats().priority,1);
 while(tasks.size)turn();
 for(let i=0;i<40000;i++)assert.equal(seen[i],i);
 assert.equal(seen.length,40000);
});
function stream(){
 const c=new EventEmitter(),tasks=new Set(),seen=[],errors=[];
 c.encryptionEnabled=true;c.onDecryptedPacket=()=>assert.fail('old batch reader');
 c.handle=b=>c.onDecryptedPacket(b);
 c.on('error',e=>errors.push(e.message));
 c.readPacket=b=>seen.push(Buffer.from(b));
 const rx=attach(c,()=>true,{version:'1.26.60',entity:7n,clock:()=>1,
  schedule:fn=>{tasks.add(fn);return fn;},cancel:fn=>tasks.delete(fn)});
 const turn=()=>{const f=[...tasks][0];tasks.delete(f);f();};
 return {c,rx,turn,tasks,seen,errors};
}
test('a single 211,809-record verified batch yields inside the frame and preserves subsequent frame order',()=>{
 const {c,rx,tasks,seen,turn,errors}=stream();
 const noise=Buffer.from([6,39,8,0,0,0,0]);
 const mixed=Buffer.concat([Buffer.from([2,19,4]),Buffer.alloc(211809*7,noise),Buffer.from([2,21,5])]);
 c.handle(mixed);c.handle(Buffer.from([2,61,6]));
 assert.equal(rx.stats().received,4096);assert.equal(rx.stats().frames,2);
 while(tasks.size)turn();
 assert.deepEqual(seen.map(b=>[...b]),[[19,4],[21,5],[61,6]]);
 const st=rx.stats();
 assert.equal(st.received,211812);assert.equal(st.drained,211812);
 assert.equal(st.hot,'set_entity_data');assert.equal(st.light,211809);
 assert.equal(st.bytes,0);assert.deepEqual(errors,[]);rx.dispose();
});
test('valid multibyte frame length and malformed batch bounds never replay a prior record',()=>{
 for(const tail of [[0],[128],[1,21,4,1],[255,255,255,255,255,1]]){
  const {c,seen,rx,errors,tasks}=stream();
  c.handle(Buffer.concat([Buffer.from([128,1]),Buffer.alloc(128,19),Buffer.from(tail)]));
  assert.equal(seen[0].length,128);assert.equal(seen.filter(x=>x.length===128).length,1);
  assert.equal(errors.length,1);assert.equal(rx.stats().bytes,0);assert.equal(tasks.size,0);
 }
});
test('native close can still see the terminal reason in a queued frame within one slice',()=>{
 const {c,seen,rx,tasks}=stream();
 c.handle(Buffer.alloc(5000*7,Buffer.from([6,39,8,0,0,0,0])));
 c.handle(Buffer.from([2,5,22]));
 rx.finish();assert.deepEqual(seen.map(b=>[...b]),[[5,22]]);
 c.emit('close');assert.equal(tasks.size,0);assert.equal(rx.stats().bytes,0);
});
test('marker-only decode preserves yaw, movement and unique removal, and yields to a second consumer',()=>{
 const {BedrockWorld}=require('../src/bedrock-world');
 const c=new EventEmitter(),decoded=[];
 c.readPacket=b=>decoded.push(b[0]);
 const view=new BedrockWorld(c,'1.26.60');
 c.emit('start_game',{runtime_entity_id:7n,dimension:0,player_position:{x:0,y:64,z:0}});
 const rx=attach(c,()=>true,{version:'1.26.60',entity:7n,view,clock:()=>0});
 const type=Buffer.from('minecraft:slime');
 const data=Buffer.alloc(48);data.writeFloatLE(42,4);data.writeFloatLE(90,28);
 const add=Buffer.concat([Buffer.from([13,201,1,9,type.length]),type,data]);
 c.readPacket(add);assert.equal(view.actorIds.get('-101'),'9');
 const a=view.actors.get('9');assert.equal(a.name,'slime');assert.equal(a.position.y,42);
 assert.equal(a.yaw,Math.PI/2);
 const move=Buffer.alloc(18);move[0]=18;move[1]=9;move.writeFloatLE(76,7);
 c.readPacket(move);assert.equal(a.position.y,76);
 c.readPacket(Buffer.from([14,201,1]));assert.equal(view.actors.size,0);
 assert.equal(rx.stats().light,3);
 c.on('add_entity',()=>{});c.readPacket(add);c.readPacket(Buffer.from([14,128]));
 assert.deepEqual(decoded,[13,14]);view.dispose();rx.dispose();
});
function unsigned(n){
 n>>>=0;const out=[];
 while(n>=128){out.push(128|(n&127));n>>>=7;}return [...out,n];
}
const zig=n=>unsigned((n<<1)^(n>>31));
function change(x,y,z,state,layer,old=false){
 return Buffer.from([21,...zig(x),...(old?unsigned(y):zig(y)),...zig(z),...unsigned(state),2,layer]);
}
function farm(version='1.26.60'){
 const {BedrockWorld}=require('../src/bedrock-world');
 const c=new EventEmitter(),seen=[],tasks=new Set();
 c.readPacket=b=>seen.push(b[0]);
 const view=new BedrockWorld(c,version);
 c.emit('start_game',{runtime_entity_id:7n,dimension:0,player_position:{x:-1,y:65.62,z:0}});
 const col={x:-1,z:0,parts:new Map()};
 view.columns.set('-1,0',col);
 const rx=attach(c,()=>true,{version,entity:7n,view,clock:()=>0,
  schedule:f=>{tasks.add(f);return f;},cancel:f=>tasks.delete(f)});
 const drain=()=>{while(tasks.size){const [f]=tasks;tasks.delete(f);f();}};
 return {rx,view,c,col,seen,drain};
}
test('all Bedrock layouts apply the right Y, both layers, signed coordinates and full state IDs',()=>{
 const {idAt,slot}=require('../src/bedrock-world');
 for(const version of require('../src/bedrock').SUPPORTED){
  const {rx,view,c,col,seen}=farm(version);
  const old=['1.21.130','1.26.0'].includes(version);
  for(const y of [-63,0,63,319])for(const layer of [0,1]){
   const id=layer?0:0xf1234567;
   c.readPacket(change(-7,y,5,id,layer,old));
   const part=col.parts.get(y>>4);
   assert.equal(idAt(layer?part.liquid:part.base,slot(-7,y,5)),id);
  }
  assert.equal(rx.stats().blockUpdates,8);assert.deepEqual(seen,[]);
  const b=change(-1,4,0,1,0,old);
  c.readPacket(Buffer.from([21,128]));c.readPacket(Buffer.concat([b,Buffer.from([3])]));
  c.on('update_block',()=>{});c.readPacket(b);
  assert.deepEqual(seen,[21,21,21]);rx.dispose();view.dispose();
 }
});
test('73,812 hot updates apply the final state, preserve order at a chunk boundary and avoid redundant column scans',()=>{
 const {rx,c,view,col,seen,drain}=farm();
 const {slot,idAt}=require('../src/bedrock-world');
 const k=slot(-1,63,0),updates=[change(-1,63,0,4,0),change(-1,63,0,5,0)];
 for(let i=0;i<73812;i++)c.readPacket(updates[i&1]);
 const rev=view.revision;c.readPacket(updates[1]);assert.equal(view.revision,rev);
 assert.equal(rx.stats().blockUpdates,73813);assert.equal(rx.stats().pending,0);
 assert.equal(idAt(col.parts.get(3).base,k),5);
 for(let i=0;i<769;i++)c.readPacket(packet(i));
 c.readPacket(updates[0]);assert.equal(idAt(col.parts.get(3).base,k),5);
 drain();assert.equal(idAt(col.parts.get(3).base,k),4);assert.equal(seen.length,769);
 const far={x:7,z:0,parts:new Map()};view.storeColumn(far);
 let calls=0;const store=view.storeColumn.bind(view);
 view.storeColumn=x=>{calls++;store(x);};
 for(let i=0;i<1000;i++)c.readPacket(change(115,65,1,i,0));
 assert.equal(calls,1);assert.equal(idAt(far.parts.get(4).base,slot(115,65,1)),999);
 rx.dispose();view.dispose();
});
