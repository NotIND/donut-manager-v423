'use strict';
const {performance}=require('node:perf_hooks');

// Protocol 1.68 reads the next compressed packet synchronously. Return the
// transform callback on the next turn after a busy slice. The stream's own
// backpressure preserves order and applies to TCP, with no extra receive FIFO.
function shareStream(wire,stats,clock=()=>performance.now()){
 const stream=wire.decompressor||wire.splitter;
 // minecraft-protocol uses readable-stream, which has its own Transform.
 if(typeof stream?._transform!=='function'||!stream._writableState||!stream._readableState)return ()=>{};
 const original=stream._transform,had=Object.hasOwn(stream,'_transform');
 let start=0,previous=-Infinity,closed=false;
 function paced(chunk,encoding,done){
  const now=clock();
  if(now-previous>=2)start=now;
  return original.call(this,chunk,encoding,(err,out)=>{
   previous=clock();
   if(closed||err||wire.state!=='play'||previous-start<3)return done(err,out);
   stats.yields++;
   setImmediate(()=>{previous=-Infinity;done(err,out);});
  });
 }
 stream._transform=paced;
 return ()=>{
  closed=true;
  if(stream._transform!==paced)return;
  if(had)stream._transform=original;else delete stream._transform;
 };
}

// Only wrap the two reviewed Mineflayer handlers. Keep every other listener,
// world notification, column and terrain packet. For a change within one
// block type the paintingsByPos cleanup cannot apply, so use the same world
// setter directly, avoiding two extra full Block reads per redstone change.
function farmBlocks(bot,stats){
 const wire=bot._client,registry=bot.registry?.blocksByStateId;
 if(bot.version!=='1.21.11'||!registry||typeof bot._updateBlockState!=='function'||
    !bot.supportFeature?.('usesMultiblockSingleLong')||!bot.supportFeature('usesMultiblock3DChunkCoords'))return ()=>{};
 const undo=[];
 function apply(point,id){
  const w=bot.world,old=w.getBlockStateId(point);
  if(Number.isInteger(old)&&Number.isInteger(registry[old]?.id)&&registry[old].id===registry[id]?.id){
   w.setBlockStateId(point,id);stats.simple++;
  }else bot._updateBlockState(point,id);
 }
 function wrap(name,signature,multi){
  const handlers=wire.rawListeners(name),orig=handlers[0];
  if(handlers.length!==1||orig.listener||!Function.prototype.toString.call(orig).includes(signature))return;
  function update(p){
   const vec=bot.entity?.position,coord=multi?p?.chunkCoordinates:p?.location;
   if(!coord||!Number.isInteger(coord.x)||!Number.isInteger(coord.y)||!Number.isInteger(coord.z)||
      !bot.world?.getBlockStateId||!bot.world?.setBlockStateId||!vec?.offset||
      vec.constructor?.name!=='Vec3'||(multi?(!Array.isArray(p.records)||!p.records.every(Number.isInteger)):!Number.isInteger(p.type)))
    return orig.apply(this,arguments);
   const Vec=vec.constructor;
   if(!multi)return apply(new Vec(coord.x,coord.y,coord.z),p.type);
   const x=coord.x*16,y=coord.y*16,z=coord.z*16;
   for(const r of p.records)apply(new Vec(x+((r>>8)&15),y+(r&15),z+((r>>4)&15)),r>>12);
  }
  wire.off(name,orig);wire.on(name,update);
  undo.push(()=>{if(wire.listeners(name).includes(update)){wire.off(name,update);wire.prependListener(name,orig);}});
 }
 wrap('block_change','updateBlockState(pt, packet.type)',false);
 wrap('multi_block_change','updateBlockState(pt, record >> 12)',true);
 return ()=>{for(const restore of undo)restore();};
}

function attach(manager,s,current){
 const bot=s.client,wire=bot._client;
 if(!wire?.on)return;
 const stats={requests:0,replies:0,last:null,changes:0,simple:0,yields:0};
 let release,restore,retired=false;
 // keepAlive:false disables the library's *reply and timer* together.
 // Supply precisely the upstream reply here, in both configuration and
 // play. session-health watches all traffic and owns the silence timeout.
 function respond(p){
  if(retired||!current()||p?.keepAliveId==null)return;
  s.lastPacketAt=stats.last=manager.now();stats.requests++;
  try{
   if(wire.ended||wire.serializer?.writable===false||wire.socket?.destroyed||
      wire.socket?.writable===false||typeof wire.write!=='function')throw Error();
   wire.write('keep_alive',{keepAliveId:p.keepAliveId});
   stats.replies++;
  }catch{if(current())manager.drop(s,'Java keepalive write failed. Reconnecting this profile.');}
 }
 function count(p,meta){
  if(meta?.name==='block_change')stats.changes++;
  else if(meta?.name==='multi_block_change')stats.changes+=p?.records?.length||0;
 }
 function ready(){
  if(retired||!current())return;
  release=shareStream(wire,stats);
  restore=farmBlocks(bot,stats);
 }
 wire.prependListener('keep_alive',respond);wire.on('packet',count);bot.once('spawn',ready);
 return {
  stats(){
   const {last,...counters}=stats;
   return {...counters,age:last==null?null:Math.max(0,manager.now()-last)};
  },
  summary(){
   if(!stats.requests&&!stats.changes)return '';
   const t=this.stats();
   return ' (Java keepalive writes '+t.replies+'/'+t.requests+
    (t.age==null?'':', last request '+(t.age/1000).toFixed(1)+'s ago')+
    ', block changes '+t.changes+', stream yields '+t.yields+')';
  },
  dispose(){
   retired=true;wire.off('keep_alive',respond);wire.off('packet',count);
   bot.off('spawn',ready);release?.();restore?.();
  }
 };
}
module.exports={attach,shareStream,farmBlocks};
