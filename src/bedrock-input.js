'use strict';
// All supported Bedrock profiles use one stationary input timer per life.
// All positions come from the server. Only predict stationary floor contact.
const {aligned}=require('./head');
const SUPPORTED=new Set(require('./bedrock').SUPPORTED);
const vec=p=>p&&['x','y','z'].every(k=>Number.isFinite(p[k]))?{x:p.x,y:p.y,z:p.z}:null;
const zero2=()=>({x:0,z:0}); // vec2f has x,z in minecraft-data (checked by host codec).
function packet(state,version='1.26.60'){
 const flags=[];
 if(state.sneak)flags.push('sneaking','sneak_down','sneak_current_raw');
 if(state.sneak!==state.sentSneak)flags.push(...(state.sneak?['start_sneaking','sneak_pressed_raw']:['stop_sneaking','sneak_released_raw']));
 if(state.teleport)flags.push('handled_teleport');
 // For stationary input a blocked downward step ends with the normal
 // next-tick velocity (gravity then drag). It does not change coordinates.
 const grounded=state.grounded===true;
 if(grounded)flags.push('vertical_collision');
 const pitch=state.pitch,yaw=state.yaw,pr=pitch*Math.PI/180,yr=yaw*Math.PI/180;
 const minor=Number(version.split('.')[2]);
 const older=version.startsWith('1.21.')||minor<40;
 const extra=!older&&minor<51?{transaction_presence:false,item_stack_request_presence:false,block_action_presence:false,vehicle_rotation_presence:false,predicted_vehicle_presence:false}:{};
 return {...extra,pitch,yaw,position:{...state.position},move_vector:zero2(),head_yaw:state.headYaw,input_data:older?Object.fromEntries(flags.map(n=>[n,true])):flags,input_mode:'mouse',play_mode:'normal',interaction_model:'crosshair',interact_rotation:{x:pitch,z:yaw},tick:state.tick+1n,delta:{x:0,y:grounded?Math.fround(-.08*.98):0,z:0},analogue_move_vector:zero2(),camera_orientation:{x:-Math.sin(yr)*Math.cos(pr),y:-Math.sin(pr),z:Math.cos(yr)*Math.cos(pr)},raw_move_vector:zero2()};
}
function attach(client,version,{current=()=>true,onError=()=>{},schedule=setInterval,cancel=clearInterval,support=()=>null,now=Date.now,onLook=()=>{},onCorrection=()=>{}}={}){
 if(!SUPPORTED.has(version))return null;
 const s={position:null,id:null,pitch:0,yaw:0,headYaw:0,tick:0n,sneak:false,sentSneak:false,teleport:false,online:false,paused:false,failed:false,timer:null};
 const own=id=>s.id!=null&&id!=null&&String(s.id)===String(id);
 function stop(){s.online=false;if(s.timer!==null){cancel(s.timer);s.timer=null;}}
 function setPosition(p,ground){
  const v=vec(p);if(!v)return false;
  if(!s.position||s.position.x!==v.x||s.position.y!==v.y||s.position.z!==v.z)s.serverGround=null;
  if(typeof ground==='boolean'){
   s.serverGround=ground;
   s.groundAt=now();
  }
  s.position=v;return true;
 }
 function look(value){
  s.head=value;
  if(!value)return true;
  return !!(s.online&&!s.dead&&!s.paused&&!s.failed&&s.position);
 }
 function needsLook(head){
  return s.head!==head||!aligned(head,s)||!aligned(head,{yaw:s.headYaw,pitch:s.pitch});
 }
 function step(){if(!current()){stop();return;}if(s.dead||!s.online||s.paused||s.failed||!s.position||client._closed)return;
  if(s.head){s.pitch=s.head.pitch;s.yaw=s.headYaw=s.head.yaw;}
  let floor=null;
  // A teleport can carry an airborne flag before the destination arrives.
  // Respect each fresh correction, then re-evaluate actual loaded support
  // at the stationary player's feet. Never invent a landing on missing data.
  const airborne=s.serverGround===false&&now()-s.groundAt<250;
  if(!s.teleport&&!airborne){
   try{floor=support(s.position);}catch{}
  }
  s.grounded=!s.teleport&&!airborne&&
   (floor===true||floor==null&&s.serverGround===true);
  s.contact=s.teleport?'teleport':s.grounded?(floor===true?'floor':'server'):
   airborne?'airborne':floor===false?'unsupported':'unknown';
  try{
   const p=packet(s,version);
   // Validate each new flag type once. queue() serializes every real input.
   if(!s.checked||(s.teleport&&!s.checkedTeleport)||(s.grounded&&!s.checkedGround)){
    const bytes=client.serializer?.createPacketBuffer({name:'player_auth_input',params:p});
    if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('input codec unavailable');
    if(client.deserializer?.parsePacketBuffer){
     const decoded=client.deserializer.parsePacketBuffer(bytes)?.data;
     if(decoded?.name!=='player_auth_input'||![decoded.params.pitch,decoded.params.yaw].every(Number.isFinite)||
      Math.abs(decoded.params.yaw-p.yaw)>.001||Math.abs(decoded.params.pitch-p.pitch)>.001)throw Error();
     const flags=decoded.params.input_data;
     const has=key=>Array.isArray(flags)?flags.includes(key):flags?.[key];
     if(s.teleport&&!has('handled_teleport'))throw Error();
     if(s.grounded&&(!has('vertical_collision')||decoded.params.delta?.y!==p.delta.y))throw Error();
    }
    if(s.teleport)s.checkedTeleport=true;
    if(s.grounded)s.checkedGround=true;
    s.checked=true;
   }
  client.queue('player_auth_input',p);
  if(!current()||client._closed)return false;
  const at=now();
  if(s.lastInputAt!=null)s.maxGap=Math.max(s.maxGap||0,Math.max(0,at-s.lastInputAt));
  s.tick=p.tick;s.lastInputAt=at;s.sentSneak=s.sneak;s.teleport=false;
  if(s.head)onLook(s.head);return true;}catch(e){s.failed=true;stop();onError('Bedrock stationary input stopped: serializer or transport rejected the packet.');}
 }
 function arm(){
  const generation=s.generation=(s.generation||0)+1;
  s.armedAt=now();
  s.timer=schedule(()=>{if(generation===s.generation)step();},50);
  s.timer?.unref?.();
 }
 function start(){
  if(s.failed||s.timer!==null)return;
  s.online=true;
  arm();
 }
 function check(){
  // A live inbound stream is unrelated to whether input is still advancing.
  // Restart one stalled timer. Never make up missing ticks in a burst.
  if(s.failed||s.dead||!s.online||s.paused||!s.position||!current()||client._closed)return false;
  if(now()-Math.max(s.armedAt,s.lastInputAt??0)<2500)return false;
  if(s.timer!==null)cancel(s.timer);
  arm();return true;
 }
 client.on('start_game',p=>{if(!current())return;s.id=p.runtime_entity_id??null;s.position=null;s.vehicle=false;s.serverGround=null;setPosition(p.player_position);s.pitch=Number.isFinite(p.rotation?.x)?p.rotation.x:0;s.yaw=Number.isFinite(p.rotation?.z??p.rotation?.y)?(p.rotation.z??p.rotation.y):0;s.headYaw=s.yaw;s.paused=!s.position;s.teleport=false;});
 client.on('move_player',p=>{
  if(!current()||!own(p.runtime_id))return;
  if(p.ridden_runtime_id!=null&&String(p.ridden_runtime_id)!=='0'){s.vehicle=true;s.paused=true;s.teleport=false;return;}
  const resume=s.paused,rotation=p.mode==='rotation'||p.mode===3;
  if(!setPosition(p.position,p.on_ground)&&!(rotation&&!s.paused&&s.position)){
   s.paused=true;s.position=null;s.teleport=false;return;
  }
  for(const [k,v] of [['pitch',p.pitch],['yaw',p.yaw],['headYaw',p.head_yaw??p.yaw]])
   if(Number.isFinite(v))s[k]=v;
  s.paused=false;s.vehicle=false;
  const teleport=p.mode==='teleport'||p.mode===2,reset=p.mode==='reset'||p.mode===1;
  if(teleport)s.teleport=true;
  if(s.sneak&&(teleport||reset))s.sentSneak=false;
  // The next stationary tick acknowledges each teleport once.
  if(s.head&&(resume||teleport||reset||needsLook(s.head)))
   onCorrection({landed:resume||teleport||reset});
 });
 client.on('correct_player_move_prediction',p=>{
  if(!current()||!(p.prediction_type==='player'||p.prediction_type===0)||s.vehicle||s.dead||
     !setPosition(p.position,p.on_ground))return;
  const resume=s.paused;
  s.paused=false;
  if(resume&&s.sneak)s.sentSneak=false;
  const yaw=p.rotation?.z??p.rotation?.y;
  if(Number.isFinite(p.rotation?.x))s.pitch=p.rotation.x;
  if(Number.isFinite(yaw))s.yaw=s.headYaw=yaw;
  if(s.head&&(resume||needsLook(s.head)))onCorrection({landed:resume});
 });
 function relocate(p){
  if(!current())return;
  s.position=null;s.serverGround=null;s.grounded=false;s.vehicle=false;s.lastInputAt=null;s.contact=null;
  s.teleport=false;
  s.paused=!setPosition(p?.position);
  if(s.sneak)s.sentSneak=false;
 }
 client.on('change_dimension',relocate);
 client.on('respawn',p=>{
  if(p?.runtime_entity_id!=null&&String(p.runtime_entity_id)!=='0'&&!own(p.runtime_entity_id))return;
  relocate(p?.state===0||p?.state==='searching_for_spawn'?null:p);
 });
 client.once('spawn',start);client.once('close',stop);client.once('kick',stop);
 return {look,needsLook,check,setDead(dead,point){
  s.dead=dead;
  relocate(dead?null:{position:point});
 },setSneak(v,refresh=false){s.sneak=v===true;if(refresh&&s.sneak)s.sentSneak=false;},stop,step,state:s};
}
module.exports={SUPPORTED,packet,attach};
