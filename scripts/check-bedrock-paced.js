'use strict';
// Offline transport check for a recovered 20 Hz session. The caller supplies
// the installed codec and connection classes. No auth, chat or live sockets.
const assert=require('node:assert/strict');
const {BedrockRepair,savedState}=require('../src/bedrock-repair');
const {packet}=require('../src/bedrock-input');
module.exports=function check({Connection,ClientStatus,Framer,codec,decoder,observe}){
 const c=new Connection(),start=9007199254741001n;
 let clock=0,count=0,received=0,inputs=0,expected=0;
 const state={id:8n,tick:0n,position:{x:0,y:65.62,z:0},pitch:0,yaw:90,headYaw:90,
  grounded:true,sneak:true,sentSneak:false,teleport:false};
 const client={connected:true,sendReliable(buf){
  count++;
  for(const bytes of Framer.decode(c,buf)){
   const {name,params}=decoder.parsePacketBuffer(bytes).data;
   if(name==='network_stack_latency'){
    assert.equal(BigInt(params.timestamp),start+BigInt(received++));
    assert.equal(Number(params.needs_response),0);
   }else{
    assert.equal(name,'player_auth_input');
    assert.equal(BigInt(params.tick),BigInt(++inputs));
    assert.equal(params.pitch,0);assert.equal(params.yaw,90);
    assert.ok(params.input_data.includes('vertical_collision'));
    assert.ok(params.input_data.includes('sneaking'));
   }
  }
  observe?.(buf);
 }};
 Object.assign(c,{status:ClientStatus.Initialized,features:{compressorInHeader:true},
  compressionReady:true,compressionLevel:1,compressionAlgorithm:'deflate',
  compressionThreshold:40,compressionHeader:0,batchHeader:0xfe,
  serializer:codec,deserializer:decoder,connection:client,options:{batchingInterval:50}});
 const s={id:'offline',client:c,status:'ONLINE',paced:true,inputController:{state},
  repairState:savedState({peer:6,combine:true,paced:true})};
 let error=null;
 const manager={sessions:new Map([[s.id,s]]),now:()=>clock,drop:(_,msg)=>{error=msg;}};
 const r=new BedrockRepair(manager,s,()=>!error,32);
 r.attach();
 try{
  for(let i=1;i<=2594;i++){
   clock=i*50;
   if(Math.floor(i*2000/2594)>expected){
    const timestamp=start+BigInt(expected++);
    c.emit('packet',{data:{name:'network_stack_latency',params:{timestamp,needs_response:1}}});
    c.queue('network_stack_latency',{timestamp,needs_response:false});
   }
   const next=packet(state);state.tick=next.tick;state.sentSneak=true;
   c.queue('player_auth_input',next);c.onTick();
  }
  assert.equal(error,null);assert.equal(inputs,2594);
  assert.equal(received,2000);assert.equal(count,2594);
  assert.equal(r.link.frames,count);assert.equal(c.sendQ.length,0);
  assert.equal(r.echoes,2000);assert.equal(r.challenges,2000);
  console.log('129.7 s paced simulation passed. 2594 inputs and 2000 latency replies in 2594 ordered frames.');
 }finally{r.dispose();}
};
