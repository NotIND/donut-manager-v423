'use strict';
const GameMenu=require('./game-menu');
const Health=require('./session-health');
const Head=require('./head');

const valid=p=>p&&[p.x,p.y,p.z].every(Number.isFinite);
const zero=()=>({x:0,y:0,z:0});
function clientReady(id){
 return {runtime_entity_id:id,state:2,position:zero()};
}
function finishAction(id){
 return {runtime_entity_id:id,action:'respawn',position:zero(),result_position:zero(),face:0};
}

// One death cycle belongs to one live connection. Chat, death messages about
// other players and routine world changes are never used as death detection.
function attach(m,s,current){
 const c=s.client,bed=s.edition==='bedrock';
 const id=()=>s.home.entityId??c.entityId;
 const own=value=>id()!=null&&value!=null&&String(value)===String(id());
 const on=(event,fn)=>c.on(event,p=>{if(current())fn(p);});
 let life=null;
 function send(name,params){
  if(!life||!current()||c._closed)return;
  try{
   if(c.serializer?.createPacketBuffer){
    const bytes=c.serializer.createPacketBuffer({name,params});
    if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error();
   }
   c.queue(name,params);
  }catch{
   m.drop(s,'Could not submit the Bedrock respawn. Reconnecting this profile.');
  }
 }
 function request(){
  if(!life||life.requested||life.ready||!current())return;
  if(bed&&id()==null)return;
  life.requested=true;
  if(bed)send('respawn',clientReady(id()));
  else try{c.respawn();}catch{
   m.log(s.id,'Java respawn request failed. Waiting for the server before reconnecting.','warning');
  }
 }
 function died(){
  if(life||!current())return;
  life={at:m.now(),positive:false,ready:false,point:null};
  m.stat(s.id).deaths++;
  s.home.died();
  s.commands?.reply('Waiting for respawn.');
  s.abortMenu?.();GameMenu.invalidateInventory(s);
  s.gameForm=s.javaDialog=s.bedContainer=null;
  if(!bed&&c.currentWindow)c.currentWindow=null;
  clearTimeout(s.sneakTimer);Head.cancel(s);
  s.inputController?.setDead(true);
  m.log(s.id,'Bot died. Waiting for respawn before checking the AFK spot.','warning');
  request();
 }
 function finish(){
  if(!life||!current()||s.status!=='ONLINE')return;
  if(bed){
   // Server-ready can arrive before the player is alive. A previous
   // position or a searching-for-spawn placeholder is never a landing.
   if(!life.point||!life.positive)return;
   s.home.lastPosition=life.point;
   s.worldView?.move(life.point);
   s.inputController?.setDead(false,life.point);
   Health.syncSneak(m,s);
  }else if(!life.spawned||!valid(c.entity?.position))return;
  life=null;
  Head.restore(m,s,{landed:true});
  m.log(s.id,'Bot respawned. Checking the saved AFK spot.');
  s.home.respawned();
 }
 function health(value){
  if(!current()||!Number.isFinite(value))return;
  c.health=value;
  if(value<=0){died();return;}
  if(life){life.positive=true;finish();}
 }
 function located(point){
  if(!life||!valid(point))return;
  life.point={x:point.x,y:point.y,z:point.z};
  finish();
 }
 function alive(){
  if(!life)return;
  life.positive=true;finish();
 }
 const controller={
  get pending(){return !!life;},
  health,
  spawned(){
   if(!life)return false;
   life.spawned=true;
   if(bed)life.positive=true;
   finish();return true;
  },
  check(){
   if(!life||!current())return;
   finish();
   if(!life)return;
   if(!life.requested&&id()!=null)request();
   if(life&&m.now()-life.at>=45000){
    m.drop(s,'Respawn did not finish. Reconnecting this profile.');
   }
  }
 };
 if(!bed){
  on('death',died);
  // After a world transfer Mineflayer can already have isAlive=false
  // when zero health arrives. It then omits its usual death event.
  on('health',()=>{if(c.isAlive===false&&Number.isFinite(c.health)&&c.health<=0)died();});
  on('forcedMove',finish);
  return controller;
 }
 on('set_health',p=>health(p?.health));
 on('death_info',died);
 on('entity_event',p=>{
  if(!own(p?.runtime_entity_id))return;
  if(p.event_id===3||p.event_id==='death_animation')died();
  if(p.event_id===18||p.event_id==='respawn')alive();
 });
 on('respawn',p=>{
  // A server may use zero for the local player's respawn packet.
  if(!p||p.runtime_entity_id!=null&&String(p.runtime_entity_id)!=='0'&&!own(p.runtime_entity_id))return;
  if(p.state===0||p.state==='searching_for_spawn'){died();request();return;}
  if(!life||!(p.state===1||p.state==='ready_to_spawn'||p.state==='server_ready'))return;
  if(!life.ready&&id()!=null){
   life.ready=true;
   send('player_action',finishAction(id()));
  }
  located(p.position);
 });
 on('move_player',p=>{
  if(!life||!own(p?.runtime_id))return;
  if(p.mode===1||p.mode==='reset'||p.mode==='respawn'||p.mode===2||p.mode==='teleport'||life.positive)
   located(p.position);
 });
 on('change_dimension',()=>{if(life)life.point=null;});
 on('play_status',p=>{if(p?.status==='player_spawn'||p?.status===3)alive();});
 return controller;
}
module.exports={attach,clientReady,finishAction};
