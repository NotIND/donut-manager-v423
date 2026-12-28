'use strict';
// Preflight for the installed connection, serializer and compressed framer.
// The final send adapter is local and never opens a game connection.
const assert=require('node:assert/strict');
const {BedrockRepair,savedState}=require('../src/bedrock-repair');
module.exports=function verifyBatches({Connection,ClientStatus,Framer,codec,decoder,observe}){
 const client=new Connection();
 const frames=[];
 Object.assign(client,{
  status:ClientStatus.Initialized,features:{compressorInHeader:true},
  compressionReady:true,compressionLevel:1,compressionAlgorithm:'deflate',
  compressionThreshold:40,compressionHeader:0,batchHeader:0xfe,
  serializer:codec,deserializer:decoder,
  connection:{connected:true,sendReliable(buf){frames.push(buf);}}
 });
 const s={id:'offline',client,status:'ONLINE',repairState:savedState({combine:true})};
 let error=null;
 const m={sessions:new Map([[s.id,s]]),now:Date.now,drop:(_,msg)=>{error=msg;}};
 const r=new BedrockRepair(m,s,()=>!error,32);
 const start=9007199254741001n;
 r.attach();
 try{
  for(let i=0;i<2342;i++){
   const timestamp=start+BigInt(i);
   client.emit('packet',{data:{name:'network_stack_latency',params:{timestamp,needs_response:1}}});
   client.queue('network_stack_latency',{timestamp,needs_response:false});
   if(i%8===7)r.link.flush(client);
  }
  r.link.flush(client);
  assert.equal(error,null);
  assert.equal(frames.length,293);
  assert.equal(r.link.frames,frames.length);
  assert.equal(r.echoes,r.challenges);
  let count=0;
  for(const frame of frames){
   for(const bytes of Framer.decode(client,frame)){
    const {name,params}=decoder.parsePacketBuffer(bytes).data;
    assert.equal(name,'network_stack_latency');
    assert.equal(BigInt(params.timestamp),start+BigInt(count++));
    assert.equal(Number(params.needs_response),0);
   }
  }
  assert.equal(count,2342);assert.equal(client.sendQ.length,0);
  observe?.(frames,client);
  console.log('Bedrock queue and framer checked 2342 ordered latency replies in 293 simulated bursts.');
 }finally{r.dispose();}
};
