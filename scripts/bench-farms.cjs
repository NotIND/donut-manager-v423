'use strict';
// Replay a generated block-heavy workload through two live schedulers in
// one Node process. No network or user profiles. --long uses virtual ticks.
const assert=require('node:assert/strict');
const {setImmediate:yieldTurn,setTimeout:sleep}=require('node:timers/promises');
const {EventEmitter}=require('node:events');
const {Transform}=require('node:stream');
const {deflateRawSync,inflateRawSync}=require('node:zlib');
const {BedrockWorld,idAt,slot}=require('../src/bedrock-world');
const {attach}=require('../src/bedrock-inbox');
const Java=require('../src/java-traffic');
const Input=require('../src/bedrock-input');
const version='1.26.60';
async function main(long){
 const started=performance.now(),ticks=long?15356:300,rate=26115;
 const c=new EventEmitter(),replies=[],inputs=[];
 c.options={version};c.encryptionEnabled=true;c.onDecryptedPacket=()=>assert.fail();
 c.handle=b=>c.onDecryptedPacket(inflateRawSync(b));
 c.readPacket=b=>{assert.equal(b[0],115);replies.push(b.readBigUInt64LE(1));};
 c.queue=(name,p)=>{assert.equal(name,'player_auth_input');inputs.push(p.tick);};
 c.serializer={createPacketBuffer:()=>Buffer.from([1])};
 const w=new BedrockWorld(c,version,()=>true,()=>()=>({name:'stone'}));
 let virtual=0;
 const input=Input.attach(c,version,{support:p=>w.support(p),
  ...(long?{now:()=>virtual,schedule:()=>1,cancel:()=>{}}:{}),onError:e=>assert.fail(e)});
 c.emit('start_game',{runtime_entity_id:1n,dimension:0,player_position:{x:0,y:65.62,z:0}});
 c.emit('spawn');
 const col={x:0,z:0,parts:new Map()};w.columns.set('0,0',col);
 const rx=attach(c,()=>true,{view:w,entity:1n});
 const cached=new Map();
 function blocks(n){
  if(!cached.has(n)){
   const packets=Array.from({length:n},(_,i)=>Buffer.from([7,21,(i&15)*2,126,(i>>4&15)*2,1+(i>>8&1),2,0]));
   cached.set(n,deflateRawSync(Buffer.concat(packets)));
  }
  return cached.get(n);
 }
 const bot=new EventEmitter(),wire=new EventEmitter(),answers=[];
 bot._client=wire;wire.state='play';wire.write=(name,p)=>{assert.equal(name,'keep_alive');answers.push(p.keepAliveId);};
 let javaChanges=0;
 wire.decompressor=new Transform({transform(b,enc,cb){
  if(b[0]===1)wire.emit('keep_alive',{keepAliveId:b.readBigInt64BE(1)});
  else{javaChanges++;wire.emit('packet',{},{name:'block_change'});}
  cb();
 }});
 const s={client:bot},traffic=Java.attach({now:Date.now,drop:()=>assert.fail()},s,()=>true);
 bot.emit('spawn');
 let challenges=0,javaRequests=0;
 const zero=Buffer.from([0]);
 try{
  for(let i=0;i<ticks;i++){
   const n=Math.floor((i+1)*rate/20)-Math.floor(i*rate/20);
   c.handle(blocks(n));
   if(Math.floor((i+1)*14569/15356)>challenges){
    const q=Buffer.from([10,115,0,0,0,0,0,0,0,0,1]);q.writeBigUInt64LE(BigInt(++challenges),2);
    c.handle(deflateRawSync(q));
   }
   for(let j=0;j<n;j++)wire.decompressor.write(zero);
   if(i%300===0){
    const data=Buffer.alloc(9);data[0]=1;data.writeBigInt64BE(BigInt(++javaRequests),1);
    wire.decompressor.write(data);
   }
   if(long){virtual+=50;input.step();await yieldTurn();}
   else await sleep(Math.max(0,started+(i+1)*50-performance.now()));
  }
  await new Promise(resolve=>wire.decompressor.end(resolve));
  while(rx.stats().frames||rx.stats().pending)await yieldTurn();
  const stats=rx.stats(),j=traffic.stats(),count=Math.floor(rate*ticks/20);
  assert.equal(stats.blockUpdates,count);assert.equal(stats.bytes,0);assert.equal(javaChanges,count);
  assert.equal(j.changes,count);assert.equal(j.replies,javaRequests);
  assert.equal(replies.length,challenges);assert.ok(replies.every((v,i)=>v===BigInt(i+1)));
  assert.ok(answers.every((v,i)=>v===BigInt(i+1)));assert.equal(idAt(col.parts.get(3).base,slot(0,63,0)),2);
  assert.ok(inputs.length>0&&inputs.every((v,i)=>v===BigInt(i+1)));
  console.log({clock:long?'virtual':'real',seconds:ticks/20,elapsedMs:Math.round(performance.now()-started),
    inputs:inputs.length,inputGapMs:input.state.maxGap,java:j,bedrock:stats,challenges});
 }finally{traffic.dispose();input.stop();w.dispose();rx.dispose();}
}
main(process.argv.includes('--long')).catch(e=>{console.error(e);process.exitCode=1;});
