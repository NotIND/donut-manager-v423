'use strict';
// Per-profile recovery. Never edit account settings or send chat, movement,
// menu actions or credential requests. The manager owns the one reconnect timer.
const {radiusPacket,packetId}=require('./bedrock');
const {BedrockLink}=require('./bedrock-link');
const Interactive=require('./bedrock-interactive');
const QUICK_MS=30000;
const STABLE_MS=90000;
const PEER_WINDOW_MS=300000;
// Count only world traffic. Chat, latency replies and our own input must
// never be taken as signs of a busy farm. No packet bodies are retained.
const worldTraffic=new Set(['add_entity','remove_entity','add_item_entity','move_entity','move_entity_delta',
 'set_entity_data','set_entity_motion','update_block','update_block_synced','update_subchunk_blocks','block_event']);
const peerClosed=reason=>reason==='code 21'||reason==='peer closed';

function savedState(previous){
 const n=previous?.quick;
 return {
  ...(Number.isSafeInteger(previous?.commandResetAt)&&previous.commandResetAt>=0?{commandResetAt:previous.commandResetAt}:{}),
  ...(Number.isInteger(previous?.peer)&&previous.peer>0&&previous.peer<=6?{peer:previous.peer}:{}),
  ...(previous?.combine===true?{combine:true}:{}),
  ...(previous?.paced===true&&!previous.paceFailed?{paced:true}:{}),
  ...(previous?.paceFailed===true?{paceFailed:true}:{}),
  ...(previous?.peer===6&&Number.isSafeInteger(previous.peerTotal)&&previous.peerTotal>=6?{peerTotal:previous.peerTotal}:{}),
  quick:Number.isInteger(n)&&n>=0&&n<=6?n:0,
  passive:previous?.passive===true,
  ackFailed:previous?.ackFailed===true
 };
}

// A RakNet reason can be a numeric code or a library-specific string. Never
// persist arbitrary transport objects, addresses, packet bytes or auth details.
const transportReasons=new Map([
 ['connectionlost','connection lost'],['connectionclosed','connection closed'],
 ['disconnectionnotification','peer closed'],['connectionclosedbyremotepeer','peer closed'],
 ['closedbyremotepeer','peer closed'],['disconnected','disconnected'],
 ['timeout','timeout'],['timedout','timeout'],['connectiontimeout','timeout'],
 ['connectiontimedout','timeout'],['connectionattemptfailed','connection attempt failed'],
 ['remoteconnectionlost','connection lost'],['econnreset','ECONNRESET'],['etimedout','timeout']
]);
function transportReason(x){
 const raw=x?.reason??x?.code??x;
 if(Number.isInteger(raw)&&raw>=0&&raw<=65535)return 'code '+raw;
 if(typeof raw!=='string'||raw.length>100)return '';
 return transportReasons.get(raw.toLowerCase().replace(/[ _-]/g,'').replace(/^id/,''))||'';
}
function serverReason(m,s,p){
 if(!p)return '';
 const msg=typeof p==='string'?p:(p.message||p.filtered_message||p.reason);
 if(Number.isInteger(msg))return 'server code '+msg;
 if(!msg)return '';
 return m.safeReason(s.id,msg);
}

class BedrockRepair{
 constructor(manager,session,current,desired){
  this.m=manager;this.s=session;this.current=current;this.desired=desired;
  this.state=session.repairState;
  this.loadBins=Array.from({length:5},()=>({time:-1,count:0}));
  this.link=new BedrockLink(manager,session,current);
  this.requests=0;this.challenges=0;this.echoes=0;
  this.lastRadiusAt=-Infinity;
  this.lastRequestAt=-Infinity;
  this.disposed=false;
 }
 countWorld(){
  const time=Math.floor(this.m.now()/1000),bin=this.loadBins[time%5];
  if(bin.time!==time){bin.time=time;bin.count=0;}
  bin.count++;
 }
 load(now){
  const time=Math.floor(now/1000);
  let peak=0,busy=0;
  for(const bin of this.loadBins)if(bin.time<=time&&bin.time>time-5){
   peak=Math.max(peak,bin.count);
   if(bin.count>=100)busy++;
  }
  return {peak,sustained:busy>=3};
 }
 get passive(){return this.state.passive;}
 // No retry, server report, previous deployment or viewer can lower the
 // saved client request. Ignore obsolete heavy and longWait journal keys.
 get radius(){return Math.max(this.desired,this.passive?0:this.s.viewerDistance||0);}
 get label(){
  const parts=[];
  if(this.s.paced)parts.push('shared 50 ms queue');
  else if(this.link.combined)parts.push('batched latency replies');
  if(this.passive)parts.push('passive viewer');
  if(this.state.quick)parts.push(this.s.status==='RECONNECT_WAIT'?'reconnecting after a short session':'checking connection stability');
  if(this.state.peer){
   const next=this.s.status==='RECONNECT_WAIT';
   const status=next?(this.state.paced?'next retry uses shared 50 ms queue':'waiting to reconnect'):
    this.s.status==='CONNECTING'?'reconnecting':'checking stability';
   parts.push('peer closes '+(this.state.peerTotal||this.state.peer)+' · '+status);
  }
  return parts.join(' · ');
 }
 log(message){this.m.log(this.s.id,'[Bedrock AutoFix] '+message,'warning');}
 attach(){
  const c=this.s.client;
  c.once('spawn',()=>{
   if(this.current()&&!this.disposed&&!this.inbox)
    this.inbox=require('./bedrock-inbox').attach(c,this.current,{
     entity:this.entityId,view:this.s.worldView,
     activity:(name,world,fast)=>{
      if(world)this.countWorld();
      if(fast){this.lastPacket=name;this.s.lastPacketAt=this.m.now();}
     }
    });
  });
  this.onTransport=reason=>{
   if(!this.current()||this.disposed)return;
   this.transport=transportReason(reason);
   // 3.61 queues accepted frames on process.nextTick but handles a native
   // close synchronously. Let an already queued kick supply the real reason
   // before close() discards the listeners. No delay or extra network read.
   const net=c.connection;
   if(this.closing||!peerClosed(this.transport)||!this.s.spawned||
      typeof net?.onCloseConnection!=='function'||typeof c.handle!=='function')return;
   const previous=net.onCloseConnection;
   const closing=(...args)=>{
    if(this.closing)return;
    this.closing=true;
    process.nextTick(()=>{
     try{this.inbox?.finish();}catch{this.inbox?.dispose();} // Transport has closed. Always complete teardown.
     if(net.onCloseConnection===closing)net.onCloseConnection=previous;
     if(!this.disposed&&this.current()&&!c._closed)previous.apply(net,args);
    });
   };
   try{net.onCloseConnection=closing;}catch{}

  };
  const tap=()=>{
   this.link.attach(c);
   const net=c.connection?.raknet;
   if(this.disposed||!net?.prependListener||!net?.removeListener||net===this.net||!this.current())return;
   this.net?.removeListener('disconnect',this.onTransport);
   this.net=net;
   // The pinned library closes the client before emitting close, without
   // forwarding this reason. Observe it before the library consumes it.
   net.prependListener('disconnect',this.onTransport);
  };
  tap();
  c.once('session',tap);c.once('join',tap);
  c.once('start_game',p=>{
   if(!this.current())return;
   tap();this.entityId=p?.runtime_entity_id;this.started=this.entityId!=null;
   if(this.s.spawned)this.finishLoading();
  });
  c.on('disconnect',p=>{
   if(this.current())this.server=serverReason(this.m,this.s,p);
  });
  c.on('packet',packet=>{
   if(!this.current())return;
   const name=packet?.data?.name;
   if(this.s.spawned&&!this.inbox&&worldTraffic.has(name))this.countWorld();
   this.link.receive(name,packet?.data?.params);
   if(name==='network_stack_latency'&&packet.data.params?.needs_response)this.challenges++;
   if(typeof name==='string'&&/^[a-z][a-z_0-9]{0,46}$/.test(name))this.lastPacket=name;
  });
  this.watchLoading(c);
  c.viewDistance=this.radius;
  const queue=c.queue;
  c.queue=(name,params)=>{
   if(c._closed||this.disposed||this.closing||!this.current())return;
   // bedrock-protocol owns the echo. Expedite its one existing response,
   // keeping the original timestamp and all previous queued packets in order.
   // No timer-generated pings, duplicate responses or retries of a sent batch.
   const echo=name==='network_stack_latency'&&params?.timestamp!=null&&
    (params.needs_response===false||params.needs_response===0);
   const flags=name==='player_auth_input'?params?.input_data:null;
   const teleported=Array.isArray(flags)?flags.includes('handled_teleport'):flags?.handled_teleport;
   if(echo||teleported){
    try{
     let result;
     if(this.s.status==='ONLINE'&&c.onTick&&Array.isArray(c.sendIds)&&Array.isArray(c.sendQ)){
      if(echo&&this.link.combined)result=this.link.batch(c,queue,name,params);
      else Interactive.submit(this.m,this.s,name,params,true,queue);
     }
     else result=queue.call(c,name,params);
     if(echo)this.echoes++;
     return result;
    }catch{
     // The upstream packet event has no exception boundary. A rejected
     // transport is retired once, never allowed to crash the whole worker.
     if(this.current())this.m.drop(this.s,'Bedrock protocol reply failed. Reconnecting this profile.');
     return;
    }
   }
   if(this.s.status==='ONLINE'&&['modal_form_response','container_close','item_stack_request'].includes(name)){
    return Interactive.submit(this.m,this.s,name,params,true,queue);
   }
   if(name!=='request_chunk_radius')return queue.call(c,name,params);
   // bedrock-protocol also queues a delayed request after resource packs.
   // Use the latest saved/effective radius, including during the join race.
   const radius=this.radius,now=this.m.now();
   if(this.s.wireView===radius&&now-this.lastRadiusAt<2500)return;
   params=radiusPacket(radius);
   let result;
   if(this.s.status==='ONLINE'&&c.onTick&&Array.isArray(c.sendIds)){
    const sent=Interactive.submit(this.m,this.s,name,params,true,queue);
    this.s.viewWrite=sent.observed?'RakNet':'Queued';
   }else{
    result=queue.call(c,name,params);
    this.s.viewWrite='Queued';
   }
   if(this.current()){this.lastRadiusAt=now;this.s.wireView=radius;}
   return result;
  };
 }
 watchLoading(c){
  // For a numbered dimension transition, the server supplies the screen
  // ID. Only finish the current transition on evidence of arrival.
  c.on('change_dimension',p=>{
   if(!this.current()||this.disposed)return;
   const id=p?.loading_screen_id;
   if(!Number.isInteger(id)||id<0||id>0xffffffff||!Number.isInteger(p.dimension)){
    this.screen=null;return;
   }
   if(this.screen?.id===id&&this.screen.dimension===p.dimension)return;
   this.screenSent=false;this.screen={id,dimension:p.dimension};
  });
  const finish=()=>{
   const screen=this.screen;
   if(!screen||screen.done||!this.current()||this.disposed||this.closing||
     !this.s.spawned||this.state.ackFailed||!c.deserializer?.parsePacketBuffer)return;
   screen.done=true;
   try{
    const name='serverbound_loading_screen',params={type:2,loading_screen_id:screen.id};
    const bytes=c.serializer.createPacketBuffer({name,params});
    const out=c.deserializer.parsePacketBuffer(bytes)?.data;
    if(out?.name!==name||out.params?.type!==2||out.params.loading_screen_id!==screen.id)throw Error();
    this.ackPacketId=packetId(bytes);
    this.screenSent=true;
    c.queue(name,params);
   }catch{
    this.state.ackFailed=true;
    this.log('Numbered loading confirmation unavailable. Keeping normal dimension acknowledgement.');
   }
  };
  c.on('level_chunk',p=>{
   if(!this.screen||!this.current()||this.screen.done||p?.dimension!==this.screen.dimension)return;
   const pos=this.s.inputController?.state?.position;
   if(pos&&Math.floor(pos.x/16)===p.x&&Math.floor(pos.z/16)===p.z)finish();
  });
  c.on('player_action',p=>{
   const id=this.s.inputController?.state?.id;
   if(id!=null&&p?.action==='dimension_change_ack'&&String(p.runtime_entity_id)===String(id))finish();
  });
  c.on('play_status',p=>{if(p?.status==='player_spawn')finish();});
 }
 setRadius(n,manual=false){
  const c=this.s.client;
  if(manual)this.state.quick=0;
  this.desired=n;
  c.viewDistance=this.radius;
  const w=this.s.worldView;
  if(w?.outer?.size)for(const [key,col] of w.outer)if(!w.inRange(col.x,col.z))w.removeFar(key);
  c.queue('request_chunk_radius',radiusPacket(this.radius));
 }
 finishLoading(){
  // A single normal load-end acknowledgement on the first diagnostic retry.
  // Never repeat it in this session, guess a screen ID or interfere with the
  // protocol's existing initialization and network latency replies.
  const c=this.s.client;
  const diagnostic=this.state.quick===1||(!this.state.quick&&this.state.peer===1);
  if(!this.started||!this.current()||!this.s.spawned||this.acked||this.screen||
     !diagnostic||this.state.ackFailed||!c?.serializer?.createPacketBuffer)return;
  try{
   const params={type:2};
   const packet=c.serializer.createPacketBuffer({name:'serverbound_loading_screen',params});
   this.ackPacketId=packetId(packet);
   if(!this.ackPacketId)throw Error();
   // Validate against the installed version's schema before sending. Some
   // serializers return bytes even if the packet name is unknown.
   if(c.deserializer?.parsePacketBuffer){
    const decoded=c.deserializer.parsePacketBuffer(packet)?.data;
    if(decoded?.name!=='serverbound_loading_screen'||decoded.params?.type!==2)throw Error();
   }
   this.acked=true;
   c.queue('serverbound_loading_screen',params);
   if(this.current())this.log('Sent one loading-complete acknowledgement on the retry.');
  }catch{
   this.state.ackFailed=true;
   this.log('Loading acknowledgement unavailable. Keeping normal protocol initialization.');
  }
 }
 viewerRequest(count){this.requests+=count;this.lastRequestAt=this.m.now();}
 pauseViewer(reason){
  if(this.passive||this.disposed)return;
  this.state.passive=true;
  this.m.checkpoint(this.s);
  this.log('Using server-supplied terrain for this run because '+reason+'.');
 }
 violation(packet){
  const code=packet?.packet_id;
  if(code===0xaf&&this.requests)this.pauseViewer('the server reported a terrain packet violation');
  if((this.acked||this.screenSent)&&code===this.ackPacketId)this.state.ackFailed=true;
  return 'Bedrock server reported a packet violation.'+(Number.isInteger(code)?' Packet ID '+code+'.':'');
 }
 onClose(reason){
  const s=this.s,now=this.m.now();
  const transport=this.transport||transportReason(reason);
  const age=s.since==null?null:Math.max(0,now-s.since);
  const detail=[age==null?'before spawn':(age/1000).toFixed(1)+'s online'];
  if(transport)detail.push('RakNet '+transport+(transport==='code 21'?' (peer closed)':''));
  if(this.challenges||this.echoes)detail.push('latency replies queued '+this.echoes+'/'+this.challenges);
  if(this.lastPacket)detail.push('last packet '+this.lastPacket);
  if(Number.isFinite(s.lastPacketAt))detail.push('idle '+(Math.max(0,now-s.lastPacketAt)/1000).toFixed(1)+'s');
  detail.push('chunks '+s.receivedChunks,'viewer requests '+this.requests);
  detail.push(...this.link.summary());
  const load=this.load(now);
  if(load.sustained)detail.push('recent world traffic peak '+load.peak+' packets/s');
  const rx=this.inbox?.stats();
  if(rx){
   detail.push('receive queue peak '+rx.peak+', max wait '+rx.maxWaitMs+'ms');
   if(rx.hot)detail.push('top tracked '+rx.hot);
   if(rx.framePeak)detail.push('frame queue peak '+rx.framePeak);
  }
  if(this.screen)detail.push(this.screenSent?'dimension load confirmed locally':'dimension load pending');
  if(this.server)return 'Bedrock server disconnect: '+this.server+' ('+detail.join(', ')+').';
  if(age!=null&&!s.home?.stat?.maintenancePending){
   if(now-this.lastRequestAt<=15000)this.pauseViewer('a connection closed shortly after a terrain request');
   // A new spawn resets ordinary connection failures. Keep repeated peer
   // closes separate from short joins and terrain failures (e.g. 116.9 s
   // of normal inbound traffic with zero viewer requests).
   if(age>=PEER_WINDOW_MS){delete this.state.peer;delete this.state.peerTotal;}
   else if(age>QUICK_MS&&peerClosed(transport)){
    const count=Math.min(Number.MAX_SAFE_INTEGER,(this.state.peerTotal||this.state.peer||0)+1);
    this.state.peer=Math.min(6,count);
    if(count>=6)this.state.peerTotal=count;
    s.failures=Math.max(s.failures,this.state.peer-1);
    // Match an active stream with many complete latency replies. Code 21
    // alone is insufficient evidence to change packet scheduling or input.
    if(now-s.lastPacketAt<=5000&&this.challenges>=30&&this.echoes===this.challenges){
     const i=s.inputController;
     const busy=i&&!i.state.failed&&!i.state.dead&&!i.state.paused&&
      Number(i.state.tick)>=age*.015&&now-i.state.lastInputAt<1000;
     if(busy&&!this.state.paceFailed){
      if(!this.state.paced)this.log('Peer closed during regular input. Combining latency replies and inputs in the next client’s normal queue.');
      this.state.paced=true;
     }else if(!this.state.combine)this.log('Active peer close. Grouping bursts of latency replies on the next connection.');
     this.state.combine=true;
    }
    if(count===1)this.log('Peer closed the session without a game reason. Reconnecting this profile and checking initialization.');
    if(count===2)this.log('Repeated peer closes. Keeping the selected route and view distance. Retry delay increases to 30 seconds.');
   }
   if(age<=QUICK_MS){
    if(this.s.paced){
     delete this.state.paced;this.state.paceFailed=true;
     this.log('Short session after shared batching. Restoring normal send timing.');
    }
    if(this.acked)this.state.ackFailed=true;
    this.state.quick=Math.min(6,this.state.quick+1);
    s.failures=Math.max(s.failures,this.state.quick-1);
    if(this.state.quick===1)this.log('Short connection. Starting a clean client on the same route.');
    if(this.state.quick===4)this.log('Repeated early closes persist. Check the server and selected route. Reconnect remains active.');
   }else this.state.quick=0;
  }
  return 'Bedrock connection closed ('+detail.join(', ')+').';
 }
 check(){
  const s=this.s,now=this.m.now();
  if(!this.current()||s.status!=='ONLINE'||s.since==null||now-s.lastPacketAt>15000)return;
  if(this.state.peer&&now-s.since>=PEER_WINDOW_MS){
   delete this.state.peer;delete this.state.peerTotal;
   this.log('Five minutes of stable play. Cleared peer-close retry history.');
   this.m.checkpoint(s);
  }
  if(!this.state.quick||now-s.since<STABLE_MS)return;
  this.state.quick=0;
  this.log('Connection stable. Normal retry timing restored.');
  this.m.checkpoint(s);
 }
 dispose(){
  this.disposed=true;this.inbox?.dispose();this.link.dispose();
  this.net?.removeListener('disconnect',this.onTransport);this.net=null;
 }
}
module.exports={BedrockRepair,savedState,transportReason,serverReason};
