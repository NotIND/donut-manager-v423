'use strict';
// Offline load test. Repeated generated game records with a small test codec.
// Deflate and timers run in real time. No accounts, authentication or sockets.
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {deflateRawSync,inflateRawSync}=require('node:zlib');
const {setTimeout:sleep}=require('node:timers/promises');
const {BedrockRepair,savedState}=require('../src/bedrock-repair');
const {BedrockWorld}=require('../src/bedrock-world');
const Input=require('../src/bedrock-input');
const RATE=211809;
const version='1.26.60';
function record(buf){
 if(!Buffer.isBuffer(buf))buf=Buffer.from(buf);
 assert.ok(buf.length<128);return Buffer.concat([Buffer.from([buf.length]),buf]);
}
function frames(){
 const type=Buffer.from('minecraft:slime');
 const fields=Buffer.alloc(48);fields.writeFloatLE(64,4);fields.writeFloatLE(90,28);
 const add=record(Buffer.concat([Buffer.from([13,81,40,type.length]),type,fields]));
 const move=record([111,40,1,0,0,0,0,0,0,0,0,1]);
 const motion=record([40,40, ...Array(12).fill(0),1]);
 const metadata=record([39,40,0,0,0,1]);
 const remove=record([14,81]);
 const group=Buffer.concat([add,...Array(6).fill(move),...Array(5).fill(metadata),...Array(3).fill(motion),remove]);
 return Array.from({length:20},(_,i)=>{
  const n=Math.floor(RATE*(i+1)/20)-Math.floor(RATE*i/20);
  return deflateRawSync(Buffer.concat([Buffer.alloc(Math.floor(n/16)*group.length,group),...Array(n%16).fill(move)]));
 });
}
async function run(seconds=8){
 const load=frames(),c=new EventEmitter(),sent=[],errors=[];
 const m={now:Date.now,drop:(_,e)=>errors.push(e),log(){}};
 Object.assign(c,{options:{version},connection:{connected:true},encryptionEnabled:true,
  handle(buf){this.onDecryptedPacket(inflateRawSync(buf));},onDecryptedPacket(){throw Error('missing stream reader');},
  serializer:{createPacketBuffer:()=>Buffer.from([1])},
  queue(name,p){sent.push({name,p});},
  readPacket(buf){
   assert.equal(buf[0],115);
   const params={timestamp:buf.readBigUInt64LE(1),needs_response:buf[9]};
   c.emit('packet',{data:{name:'network_stack_latency',params}});
   if(params.needs_response)c.queue('network_stack_latency',{timestamp:params.timestamp,needs_response:false});
  }});
 c.on('error',e=>errors.push(e.message));
 const s={id:'test',client:c,status:'ONLINE',spawned:true,repairState:savedState({peer:6,combine:true})};
 const repair=new BedrockRepair(m,s,()=>true,32);repair.attach();
 s.worldView=new BedrockWorld(c,version);
 s.inputController=Input.attach(c,version,{support:()=>true,onError:e=>errors.push(e)});
 s.inputController.setSneak(true);
 c.emit('start_game',{runtime_entity_id:7n,player_position:{x:0,y:65.62,z:0},rotation:{x:0,z:90},dimension:0});
 c.emit('spawn');
 const start=performance.now();
 let challenges=0;
 try{
  for(let i=0;i<seconds*20;i++){
   if(performance.now()>start+seconds*1000+10000)throw Error('overload');
   c.handle(load[i%20]);
   if(Math.floor((i+1)*1354/1860)>challenges){
    const buf=Buffer.alloc(10);buf[0]=115;buf[9]=1;buf.writeBigUInt64LE(9007199254740993n+BigInt(challenges++),1);
    c.handle(deflateRawSync(record(buf)));
   }
   await sleep(Math.max(0,start+(i+1)*50-performance.now()));
  }
  while(repair.inbox.stats().frames||repair.inbox.stats().pending){
   if(performance.now()>start+seconds*1000+10000)throw Error('backlog');
   await sleep(1);
  }
  const stats=repair.inbox.stats();
  const ticks=sent.filter(x=>x.name==='player_auth_input');
  const echoes=sent.filter(x=>x.name==='network_stack_latency');
  console.log({seconds,elapsedMs:Math.round(performance.now()-start),records:seconds*RATE,
   ticks:ticks.length,echoes:echoes.length,longestInputGapMs:s.inputController.state.maxGap,...stats});
  assert.deepEqual(errors,[]);
  assert.equal(stats.drained,seconds*RATE+challenges);assert.equal(stats.light,seconds*RATE);
  assert.equal(stats.bytes,0);assert.equal(stats.pending,0);assert.equal(stats.frames,0);
  assert.equal(echoes.length,challenges);
  assert.ok(echoes.every(({p},i)=>p.timestamp===9007199254740993n+BigInt(i)&&!p.needs_response));
  assert.ok(ticks.length>0&&ticks.every(({p},i)=>p.tick===BigInt(i+1)&&p.input_data.includes('sneaking')));
  assert.equal(repair.radius,32);assert.equal(s.worldView.actors.size,0);
 }finally{s.inputController.stop();repair.dispose();s.worldView.dispose();}
}
if(require.main===module)run(process.argv.includes('--long')?93:8).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={frames,run};
