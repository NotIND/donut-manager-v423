'use strict';
const rad=Math.PI/180;
const wrap=y=>((y+180)%360+360)%360-180;
function saved(value){
 if(value==null)return null;
 if(!Number.isFinite(value.yaw)||!Number.isFinite(value.pitch)||Math.abs(value.pitch)>90||Math.abs(value.yaw)>360)
  throw Error('Choose a valid head direction.');
 return {yaw:wrap(value.yaw),pitch:value.pitch};
}
function current(s){
 if(!s||s.status!=='ONLINE')return null;
 const bed=s.edition==='bedrock',e=bed?s.worldView:s.client?.entity;
 if(!e||bed&&!e.p||![e.yaw,e.pitch].every(Number.isFinite))return null;
 return {yaw:wrap(bed?e.yaw:180-e.yaw/rad),pitch:Math.max(-90,Math.min(90,bed?e.pitch:-e.pitch/rad))};
}
// Mineflayer rounds changes in 0.15 degree increments. Compare on the circle.
function aligned(a,b){
 return !!a&&!!b&&Math.abs(wrap(a.yaw-b.yaw))<=.16&&Math.abs(a.pitch-b.pitch)<=.16;
}
function live(m,s){
 return s?.status==='ONLINE'&&m.sessions.get(s.id)===s&&!s.stopping&&!!s.client;
}
function cancel(s){
 clearTimeout(s.lookTimer);
 s.lookTimer=s.lookPlan=s.pendingTurn=null;
}
function observeJava(s,p){
 if(!s.head||!Number.isFinite(p?.pitch)||!Number.isFinite(p?.yaw))return;
 // Check the angles immediately. Mineflayer reuses its movement object.
 s.pendingTurn=aligned(s.head,p)?null:(s.pendingTurn??{});
}
function apply(m,s){
 if(!live(m,s))return false;
 const head=s.head;
 if(head||s.viewCache)s.viewCache=null;
 if(s.edition==='bedrock'){
  if(!s.inputController)return !head;
  return s.inputController.look(head);
 }
 if(!head)return true;
 if(s.respawn?.pending)return false;
 const client=s.client,wire=client._client;
 if(!client?.entity||typeof client.look!=='function'||wire?.state&&wire.state!=='play')return false;
 const failed=()=>{
  if(live(m,s)&&s.head===head&&m.now()-(s.lookErrorAt??-Infinity)>=30000){
   s.lookErrorAt=m.now();
   m.log(s.id,'Head direction saved. Could not apply it to the current Java player.','warning');
  }
 };
 try{
  if(!aligned(head,current(s)))s.pendingTurn={at:m.now()};
  Promise.resolve(client.look(wrap(180-head.yaw)*rad,-head.pitch*rad,true)).catch(failed);
  return true;
 }catch{failed();return false;}
}
function lookPacket(head,entity){
 const onGround=entity.onGround;
 return {yaw:head.yaw,pitch:head.pitch,onGround,flags:{onGround,hasHorizontalCollision:entity.isCollidedHorizontally===true}};
}
function check(m,s,confirm=false){
 if(!live(m,s)||!s.head||s.respawn?.pending)return;
 const bed=s.edition==='bedrock',wire=s.client._client;
 if(!bed&&wire?.state&&wire.state!=='play')return;
 const now=m.now(),actual=current(s);
 if(!actual)return;
 if(confirm||!aligned(s.head,actual)||bed&&s.inputController?.needsLook?.(s.head)){
  apply(m,s);
  return;
 }
 // A server rotation can change the entity without a forcedMove. While the
 // destination chunk loads, physics may skip the normal outbound look entirely.
 // Give it time first. Send at most one orientation-only fallback per correction.
 if(bed||!s.pendingTurn)return;
 s.pendingTurn.at??=now;
 const e=s.client.entity;
 if(now-s.pendingTurn.at<700||wire?.state!=='play'||wire.ended||wire.serializer?.writable===false||
    !wire.write||typeof e?.onGround!=='boolean'||![e.position?.x,e.position?.y,e.position?.z].every(Number.isFinite))return;
 s.pendingTurn=null;
 try{wire.write('look',lookPacket(s.head,e));}
 catch{m.log(s.id,'Could not submit the saved Java turn.','warning');}
}
function restore(m,s,{landed=false,confirm=false}={}){
 if(!live(m,s)||!s.head)return;
 if(landed){s.followRevision=(s.followRevision||0)+1;s.viewCache=null;}
 // A turn-only Bedrock teleport packet can be consumed as the acknowledgement.
 // Follow it with one ordinary turn after landing, then send only on real drift.
 const prior=s.lookPlan;
 if(prior?.first&&(!landed||prior.landed)){prior.confirm||=confirm;return;}
 clearTimeout(s.lookTimer);
 const plan=s.lookPlan={head:s.head,first:true,confirm,landed};
 function arm(ms,next){
  s.lookTimer=setTimeout(()=>{
   if(s.lookPlan!==plan||s.head!==plan.head||!live(m,s))return;
   plan.first=false;
   check(m,s,plan.confirm);plan.confirm=false;
   if(s.lookPlan!==plan)return;
   if(next)next();
   else s.lookTimer=s.lookPlan=null;
  },ms);
  s.lookTimer.unref?.();
 }
 arm(350,()=>arm(850,()=>arm(2300)));
}
module.exports={saved,current,apply,restore,check,cancel,observeJava,lookPacket,aligned};
