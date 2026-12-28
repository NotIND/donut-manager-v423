'use strict';
const {performance}=require('node:perf_hooks');
const {headless,names,world}=require('./bedrock-headless');
// Allocation grows with demand. Fixed pages avoid copying a giant queue as
// it drains. Scheduling slices are not receive limits.
const SLICE_MS=3;
class Fifo{
 constructor(){this.reset();}
 reset(){this.first=this.last={items:[]};this.length=this.offset=this.bytes=0;}
 push(buf,at){
  if(this.last.items.length===512)this.last=this.last.next={items:[]};
  this.last.items.push({buf,at});this.bytes+=buf.length;this.length++;
 }
 shift(){
  const {items}=this.first;
  const item=items[this.offset];items[this.offset++]=null;
  this.bytes-=item.buf.length;
  if(!--this.length)this.reset();
  else if(this.offset===items.length){this.first=this.first.next;this.offset=0;}
  return item;
 }
}
// The pinned client calls handle() on nextTick. Bound both frame processing
// and game decoding so a burst cannot repeatedly postpone the input clock.
// Encryption, checksum, compression, login and serialization stay upstream.
function attach(c,current,{clock=()=>performance.now(),schedule=setImmediate,cancel=clearImmediate,
 version=c.options?.version,entity,view,activity}={}){
 const read=c.readPacket,handle=c.handle;
 if(typeof read!=='function')return null;
 const fast=headless(c,version,entity,view);
 const packets=new Fifo(),frames=new Fifo();
 let stopped=false,task=null,cursor=null,deadline=0,used=0,scanned=0,opened=0;
 let blockUpdates=0,peak=0,framePeak=0,wait=0,received=0,drained=0,light=0,priority=0;
 const bins=Array.from({length:4},()=>({total:0,light:0}));
 const counts=new Uint32Array(256);
 let period=Math.floor(clock()/250),index=0,hot=0,hotCount=0;
 function roll(now){
  const p=Math.floor(now/250);
  if(p<=period)return;
  for(let i=0;i<Math.min(4,p-period);i++){
   index=(index+1)%4;bins[index].total=bins[index].light=0;
  }
  period=p;
 }
 const live=()=>!stopped&&!c._closed&&current();
 const bytes=()=>frames.bytes+packets.bytes+(cursor?.buf.length||0);
 function player(p){fast?.player(p?.runtime_entity_id);}
 function dispose(){
  stopped=true;
  if(task!==null)cancel(task);
  task=null;cursor=null;frames.reset();packets.reset();
  c.removeListener('start_game',player);c.removeListener('close',dispose);
 }
 function fail(err){
  if(stopped)return;
  dispose();
  if(c.listenerCount('error'))c.emit('error',err);else c.close?.();
 }
 function deliver(buf){
  drained++;used++;
  const id=buf[0];
  if(id===21&&fast?.block?.(buf,1,buf.length)){
   blockUpdates++;bins[index].light++;light++;activity?.(names[id],false,true);return;
  }
  if(fast&&(id===13||id===14||id===18)&&fast.marker(buf)){
   bins[index].light++;light++;activity?.(names[id],false,true);return;
  }
  return read.call(c,buf);
 }
 function start(now){
  if(task!==null)return;
  deadline=now+SLICE_MS;used=scanned=opened=0;
  task=schedule(turn);
 }
 function receive(b,i,end,now,at){
  const id=b[i]===0xac&&b[i+1]===1?172:b[i];
  roll(now);received++;bins[index].total++;
  const name=names[id];
  if(name&&++counts[id]>hotCount){hot=id;hotCount=counts[id];}
  // Work directly from a verified frame only when no older state is
  // waiting. Never let a new block overtake a chunk, teleport or reset.
  const block=id===21&&!packets.length&&fast?.block?.(b,i+1,end);
  if(block)blockUpdates++;
  const skip=block||fast?.skip(id,b,i+1,end);
  if(name)activity?.(name,world.has(id),skip);
  if(skip){drained++;light++;bins[index].light++;return;}
  if(id===11)fast?.player(null);
  // A latency challenge has no game-state dependency. Run the original
  // decoder and its one echo handler now. A terminal server disconnect
  // must also be visible before the native close removes the listeners.
  const urgent=id===5||id===115&&end-i===10;
  const direct=!packets.length&&used<768&&(now<deadline||used<8&&end-i<=4096);
  if(urgent||direct){
   if(urgent&&!direct)priority++;
   // Isolate retained packets from the backing store of an inflated frame.
   return deliver(i===0&&end===b.length?b:Buffer.from(b.subarray(i,end)));
  }
  packets.push(Buffer.from(b.subarray(i,end)),at);
  peak=Math.max(peak,packets.length);
 }
 c.readPacket=function(buf){
  if(!live())return;
  const now=clock();start(now);
  return receive(buf,0,buf.length,now,now);
 };
 // Stream validated length-prefixed records from an already verified batch.
 // Framer.getPackets normally copies every record before the first callback.
 // Keep a cursor across turns instead, including for a single huge batch.
 function scan(until,closing=false){
  const batch=cursor,b=batch.buf;
  while(batch.offset<b.length&&live()){
   const now=clock();
   // Keep the remainder in this batch instead of allocating thousands
   // of individual packets when the game's decoder is already behind.
   if(!closing&&packets.length)return;
   if(scanned&&(scanned>=4096||now>=until))return;
   let i=batch.offset,length=0,scale=1;
   for(;;){
    if(i>=b.length||scale>268435456)throw Error('Invalid Bedrock frame length.');
    const byte=b[i++];length+=(byte&127)*scale;
    if(byte<128)break;
    scale*=128;
   }
   const end=i+length;
   if(!length||end>b.length)throw Error('Truncated Bedrock frame.');
   batch.offset=end;scanned++;wait=Math.max(wait,now-batch.at);
   receive(b,i,end,now,batch.at);
  }
  cursor=null;
 }
 let frameAt,frameUntil,finishing=false;
 function open(buf,at,until){
  frameAt=at;frameUntil=until;opened++;
  try{handle.call(c,buf);}finally{frameAt=frameUntil=undefined;}
 }
 if(fast&&c.encryptionEnabled&&typeof handle==='function'&&typeof c.onDecryptedPacket==='function'){
  c.onDecryptedPacket=function(buf){
   if(!live())return;
   if(!Buffer.isBuffer(buf)||cursor)return fail(Error('Unexpected Bedrock batch.'));
   const now=clock();start(now);
   cursor={buf,offset:0,at:frameAt??now};
   try{scan(frameUntil??deadline,finishing);}catch(err){fail(err);}
  };
  c.handle=function(buf){
   if(!live())return;
   const now=clock();start(now);
   if(!cursor&&!frames.length&&opened<64&&now<deadline){
    try{open(buf,now,deadline);}catch(err){fail(err);}
   }else{
    frames.push(Buffer.from(buf),now);framePeak=Math.max(framePeak,frames.length);
   }
  };
 }
 function runFrames(until){
  if(cursor)scan(until,finishing);
  while(!cursor&&(finishing||!packets.length)&&frames.length&&live()&&opened<64&&clock()<until){
   const item=frames.shift();wait=Math.max(wait,clock()-item.at);
   open(item.buf,item.at,until);
  }
 }
 function turn(){
  if(!live()){dispose();return;}
  const now=clock();deadline=now+SLICE_MS;scanned=used=opened=0;
  try{
   // Reserve half the turn for queued game state when both stages are busy.
   runFrames(packets.length?now+SLICE_MS/2:deadline);
   while(packets.length&&live()&&used<768&&(used===0||clock()<deadline)){
    const item=packets.shift();wait=Math.max(wait,clock()-item.at);
    deliver(item.buf);
   }
  }catch(err){fail(err);return;}
  task=null;
  if(!live())dispose();
  else if(cursor||frames.length||packets.length)task=schedule(turn);
 }
 c.once('close',dispose);c.on('start_game',player);
 return {dispose,finish(){
  // Bounded final opportunity for a queued server reason. Never play
  // through a whole gameplay backlog after the connection has gone.
  if(!live()||(!cursor&&!frames.length))return;
  scanned=opened=0;used=768;
  finishing=true;try{runFrames(clock()+SLICE_MS);}finally{finishing=false;}
 },stats(){
  roll(clock());
  return {received,drained,pending:packets.length,bytes:bytes(),peak,priority,blockUpdates,
   frames:frames.length+Number(!!cursor),framePeak,light,hot:names[hot]||null,
   maxWaitMs:Math.round(wait),rate:bins.reduce((s,b)=>s+b.total,0),
   lightRate:bins.reduce((s,b)=>s+b.light,0)};
 }};
}
module.exports={attach};
