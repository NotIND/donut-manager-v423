'use strict';
// The upgrade preflight calls this with the installed 1.26.60 codec.
// No login, sockets or customer data. Exercise the same Framer format as
// the client and ensure the local player's entity updates are preserved.
const assert=require('node:assert/strict');
const {attach}=require('../src/bedrock-inbox');
module.exports=function check({Framer,Connection,codec,decoder}){
 const c=new Connection(),seen=[];
 c.options={version:'1.26.60'};
 c.features={compressorInHeader:true};c.encryptionEnabled=true;
 c.readPacket=b=>seen.push(decoder.parsePacketBuffer(b).data);
 const rx=attach(c,()=>true,{entity:7n,clock:()=>0});
 try{
  const batch=new Framer(c);
  for(const id of [8n,7n]){
   const b=codec.createPacketBuffer({name:'set_entity_motion',params:{
    runtime_entity_id:id,velocity:{x:0,y:0,z:0},tick:4n
   }});
   assert.equal(b[0],40);batch.addEncodedPacket(b);
  }
  const timestamp=9007199254740993n;
  batch.addEncodedPacket(codec.createPacketBuffer({name:'network_stack_latency',
   params:{timestamp,needs_response:true}}));
  c.onDecryptedPacket(batch.getBuffer());
  assert.equal(rx.stats().light,1);
  assert.deepEqual(seen.map(x=>x.name),['set_entity_motion','network_stack_latency']);
  assert.equal(BigInt(seen[0].params.runtime_entity_id),7n);
  assert.equal(BigInt(seen[1].params.timestamp),timestamp);
  console.log('Bedrock receive check passed. Local player and latency packets preserved.');
 }finally{rx.dispose();}
};
