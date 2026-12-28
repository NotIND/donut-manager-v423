'use strict';
// Diagnostics stop at the local transport. A successful sendReliable call does
// not establish remote receipt. Keep only counts, timing and the last local
// input tick referenced by the server. Never retain buffers or timestamps
// from latency packets.
class BedrockLink{
 constructor(manager,session,current){
  this.m=manager;this.s=session;this.current=current;
  this.frames=0;this.rejected=0;this.lastFrame=null;this.lastTick=0n;
  this.combined=session.paced||session.repairState.combine===true;
  this.lastCorrection=0n;this.corrections=0;
 }
 attach(c){
  const net=c.connection;
  if(this.closed||!this.current()||this.net===net||typeof net?.sendReliable!=='function')return;
  this.detach();
  const link=this,send=net.sendReliable,own=Object.hasOwn(net,'sendReliable');
  function observed(...args){
   // The pinned library can swallow adapter errors in background batches.
   // An interactive submit can also detect this synchronously. Retire once.
   let accepted=false;
   try{
    const result=send.apply(this,args);
    accepted=result!==false&&this.connected!==false;
    return result;
   }finally{
    if(!link.closed&&link.current()){
     if(accepted){link.frames++;link.lastFrame=link.m.now();}
     else if(++link.rejected===1)queueMicrotask(()=>{
      if(!link.closed&&link.current())link.m.drop(link.s,'Bedrock transport rejected an outgoing batch. Reconnecting this profile.');
     });
    }
   }
  }
  try{net.sendReliable=observed;}catch{return;}
  this.net=net;
  this.release=()=>{
   if(net.sendReliable!==observed)return;
   if(own)net.sendReliable=send;
   else delete net.sendReliable;
  };
 }
 detach(){
  this.release?.();this.net=null;this.release=null;
 }
 receive(name,p){
  if(!p||p.tick==null)return;
  const state=this.s.inputController?.state;
  if(!state||state.id==null||state.tick===0n)return;
  if(name==='correct_player_move_prediction'){
   if(p.prediction_type!=='player'&&p.prediction_type!==0)return;
  }else{
   if(!['move_player','set_entity_data','update_attributes'].includes(name))return;
   const id=name==='move_player'?p.runtime_id:p.runtime_entity_id;
   if(id==null||String(id)!==String(state.id))return;
  }
  try{
   const tick=BigInt(p.tick);
   if(tick>this.lastTick&&tick<=state.tick)this.lastTick=tick;
   if(name==='correct_player_move_prediction'&&tick>0n&&tick<=state.tick){
    this.corrections++;
    if(tick>this.lastCorrection)this.lastCorrection=tick;
   }
  }catch{}
 }
 // On high-rate connections, preserve every requested echo but group a burst
 // in the library's existing ordered queue. Never requeue any bytes. A normal
 // tick or interactive action may have already drained the batch.
 batch(c,queue,name,params){
  const before=c.sendQ.length;
  const result=queue.call(c,name,params);
  if(c.sendQ.length===before)return result;
  if(this.flushTimer&&this.batchQueue?.deref()!==c.sendQ){
   clearTimeout(this.flushTimer);
   this.flushTimer=null;
  }
  if(!this.flushTimer){
   // In shared mode the client's own 50 ms tick usually wins. Keep a
   // bounded fallback if it ever stalls. A prior flush is never replayed.
   const active=this.batchQueue=new WeakRef(c.sendQ);
   this.flushTimer=setTimeout(()=>{
    if(this.batchQueue!==active)return;
    this.flushTimer=null;
    if(active.deref()===c.sendQ&&c.sendIds?.includes('network_stack_latency'))this.flush(c);
   },this.s.paced?50:10);
   this.flushTimer.unref?.();
  }
  if(c.sendQ.length>=16)this.flush(c);
  return result;
 }
 flush(c){
  clearTimeout(this.flushTimer);this.flushTimer=null;this.batchQueue=null;
  if(this.closed||!this.current()||c._closed||!c.sendQ?.length)return;
  try{c.onTick();}
  catch{if(this.current())this.m.drop(this.s,'Bedrock outgoing batch failed. Reconnecting this profile.');}
 }
 summary(){
  const now=this.m.now(),i=this.s.inputController;
  const age=t=>t==null?'none':(Math.max(0,now-t)/1000).toFixed(1)+'s ago';
  const items=[];
  if(this.net)items.push('RakNet handoffs '+this.frames+' (last '+age(this.lastFrame)+')');
  if(i){
   const mode=i.state.failed?'failed':i.state.dead?'respawning':i.state.paused?'paused':'stationary';
   items.push(mode+' inputs '+i.state.tick+' (last '+age(i.state.lastInputAt)+')');
  }
  if(this.lastTick)items.push('server tick reference '+this.lastTick+' (not a receipt)');
  if(this.corrections)items.push('player corrections '+this.corrections+' (tick '+this.lastCorrection+')');
  if(i){
   items.push('ground contact '+(i.state.contact||'unknown'));
   if(i.state.maxGap!=null)items.push('longest input gap '+i.state.maxGap+'ms');
  }
  if(this.s.paced)items.push('shared 50 ms queue');
  else if(this.combined)items.push('batched replies');
  return items;
 }
 dispose(){
  this.closed=true;clearTimeout(this.flushTimer);this.flushTimer=null;this.batchQueue=null;
  this.detach();
 }
}
module.exports={BedrockLink};
