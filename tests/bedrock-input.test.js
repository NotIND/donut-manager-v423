'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const I=require('../src/bedrock-input');
function fixture(t,version='1.26.60'){
 const c=new EventEmitter();c.serializer={createPacketBuffer:()=>Buffer.from([1])};c.packets=[];c.queue=(name,p)=>c.packets.push([name,p]);let tick;let cancelled=0;let errors=[];const input=I.attach(c,version,{schedule:fn=>{tick=fn;return 1},cancel:()=>cancelled++,onError:e=>errors.push(e)});t.after(()=>input?.stop());return {c,input,step:()=>tick?.(),cancelled:()=>cancelled,errors};
}
const start=c=>{c.emit('start_game',{runtime_entity_id:42n,player_position:{x:10,y:60,z:20},rotation:{x:0,z:90}});c.emit('spawn');};
test('stationary packets follow server position, monotonically tick and acknowledge own teleport once',t=>{const {c,input,step}=fixture(t);step();assert.equal(c.packets.length,0);start(c);step();assert.equal(c.packets[0][1].tick,1n);assert.deepEqual(c.packets[0][1].position,{x:10,y:60,z:20});c.emit('move_player',{runtime_id:17n,position:{x:100,y:60,z:20}});step();assert.equal(c.packets.at(-1)[1].position.x,10);c.emit('move_player',{runtime_id:42n,position:{x:11,y:61,z:21},mode:'teleport',pitch:12,yaw:30,head_yaw:30});step();assert.equal(c.packets.at(-1)[1].tick,3n);assert.ok(c.packets.at(-1)[1].input_data.includes('handled_teleport'));step();assert.ok(!c.packets.at(-1)[1].input_data.includes('handled_teleport'));assert.equal(input.state.position.x,11);});
test('sneak starts, holds and releases using schema flags, with no movement input',t=>{const {c,input,step}=fixture(t);start(c);input.setSneak(true);step();assert.ok(c.packets.at(-1)[1].input_data.includes('start_sneaking'));step();assert.ok(c.packets.at(-1)[1].input_data.includes('sneaking'));assert.ok(!c.packets.at(-1)[1].input_data.includes('start_sneaking'));input.setSneak(false);step();assert.ok(c.packets.at(-1)[1].input_data.includes('stop_sneaking'));assert.deepEqual(c.packets.at(-1)[1].move_vector,{x:0,z:0});});
test('dimension/respawn pauses until own server move; close and kick stop ticks',t=>{const {c,step,cancelled}=fixture(t);start(c);step();c.emit('change_dimension',{});step();assert.equal(c.packets.length,1);c.emit('move_player',{runtime_id:42n,position:{x:1,y:2,z:3},mode:'reset'});step();assert.equal(c.packets.length,2);c.emit('respawn',{});step();assert.equal(c.packets.length,2);c.emit('kick',{message:'End of stream'});step();assert.equal(cancelled(),1);assert.equal(c.packets.length,2);});
test('input serialization failure stops sending; unsupported versions have no input controller',t=>{const {c,step,errors}=fixture(t);start(c);c.serializer.createPacketBuffer=()=>{throw Error('bad codec')};step();step();assert.equal(errors.length,1);assert.equal(c.packets.length,0);assert.equal(I.attach(new EventEmitter(),'1.00.99'),null);});
test('LAN mode allows only private IPv4 and localhost',()=>{const {localAddress}=require('../src/termux-lan');for(const h of ['localhost','127.0.0.1','10.1.1.1','192.168.0.2','172.31.1.2'])assert.equal(localAddress(h),true);for(const h of ['donutsmp.net','8.8.8.8','172.32.0.1','::1','example.com'])assert.equal(localAddress(h),false);});

test('stationary input follows actual floor contact, resets on teleport and respects loss of support',t=>{
 const {c,step}=fixture(t);start(c);
 const move=(on_ground,mode='normal')=>c.emit('move_player',{runtime_id:42n,on_ground,mode,position:{x:10,y:65.62,z:21}});
 const last=()=>c.packets.at(-1)[1];
 move(true);step();assert.ok(last().input_data.includes('vertical_collision'));
 assert.equal(last().delta.y,Math.fround(-.08*.98));assert.equal(last().position.y,65.62);
 assert.deepEqual(last().move_vector,{x:0,z:0});
 move(false);step();assert.equal(last().delta.y,0);assert.ok(!last().input_data.includes('vertical_collision'));
 move(true,'teleport');step();assert.deepEqual(last().input_data,['handled_teleport']);
 step();assert.ok(last().input_data.includes('vertical_collision'));
 c.emit('change_dimension',{position:{x:10,y:65.62,z:21}});step();assert.equal(last().delta.y,0);
 c.emit('correct_player_move_prediction',{prediction_type:'player',position:{x:6,y:65.62,z:2},on_ground:true});step();
 assert.ok(last().input_data.includes('vertical_collision'));
});
test('an authoritative player correction resumes input after a missing dimension position, never while riding',t=>{
 const {c,step}=fixture(t);start(c);c.emit('change_dimension',{});step();assert.equal(c.packets.length,0);
 const point={x:-64,y:70,z:12};
 c.emit('correct_player_move_prediction',{prediction_type:'player',position:point});step();
 assert.deepEqual(c.packets[0][1].position,point);
 c.emit('move_player',{runtime_id:42n,ridden_runtime_id:9n,position:point});
 c.emit('correct_player_move_prediction',{prediction_type:0,position:point});step();assert.equal(c.packets.length,1);
 c.emit('move_player',{runtime_id:42n,ridden_runtime_id:0n,position:point});step();assert.equal(c.packets.length,2);
});
test('stalled input clock replaces exactly one timer, skips lost ticks and ignores old callbacks',t=>{
 let clock=100,stopped=0;const jobs=[],c=new EventEmitter(),packets=[];
 c.queue=(name,p)=>packets.push(p);c.serializer={createPacketBuffer:()=>Buffer.from([1])};
 const i=I.attach(c,'1.26.60',{now:()=>clock,schedule:fn=>{jobs.push(fn);return jobs.length;},cancel:()=>stopped++});
 start(c);jobs[0]();clock+=2500;assert.equal(i.check(),true);assert.equal(i.check(),false);
 jobs[0]();assert.equal(packets.length,1);jobs[1]();assert.equal(packets[1].tick,2n);assert.equal(stopped,1);
 c.emit('change_dimension',{});clock+=20000;assert.equal(i.check(),false);
 c.emit('close');jobs[1]();assert.equal(packets.length,2);assert.equal(stopped,2);
});
test('the floor check uses only the bot column and invalidates removed or uncertain support',()=>{
 const {BedrockWorld}=require('../src/bedrock-world');
 const c=new EventEmitter();c.queue=()=>assert.fail('no view request');
 const w=new BedrockWorld(c,'1.26.60',()=>true,()=>id=>({name:['air','stone','water','oak_slab'][id]}));
 const p={x:-.25,y:65.62,z:.5};c.emit('start_game',{runtime_entity_id:5n,player_position:p,dimension:0});
 assert.equal(w.support(p),null);
 w.columns.set('-1,0',{x:-1,z:0,parts:new Map([[3,{base:{ids:[1]}}]])});
 assert.equal(w.support(p),true);assert.equal(w.support({...p,y:64.82}),null);
 for(const [block_runtime_id,support] of [[0,false],[1,true],[2,false],[3,null]]){
  c.emit('update_block',{position:{x:-1,y:63,z:0},block_runtime_id,layer:0});
  assert.equal(w.support(p),support);
 }
 c.emit('change_dimension',{dimension:1,position:p});assert.equal(w.support(p),null);w.dispose();
});
test('teleport airborne state expires only with fresh loaded support, a new correction takes precedence',t=>{
 let now=0,solid=null;
 const events=[],c=new EventEmitter();c.queue=(name,p)=>events.push(p);
 c.serializer={createPacketBuffer:()=>Buffer.from([1])};
 const i=I.attach(c,'1.26.60',{now:()=>now,schedule:()=>42,cancel:()=>{},support:()=>solid});
 const position={x:5,y:66.62,z:21};start(c);
 c.emit('move_player',{mode:'teleport',runtime_id:42n,position,on_ground:false});
 i.step();assert.ok(events[0].input_data.includes('handled_teleport'));
 const contact=()=>{i.step();assert.deepEqual(events.at(-1).position,position);return events.at(-1).input_data.includes('vertical_collision');};
 solid=true;now=249;assert.equal(contact(),false);
 solid=null;now=250;assert.equal(contact(),false);
 solid=true;now=300;assert.equal(contact(),true);
 c.emit('correct_player_move_prediction',{prediction_type:'player',position,on_ground:false});
 now=500;assert.equal(contact(),false);now=551;assert.equal(contact(),true);
 solid=false;now=600;assert.equal(contact(),false);
 assert.equal(events.filter(x=>x.input_data.includes('handled_teleport')).length,1);i.stop();
});
test('stationary footprint checks slab, carpet, trapdoor and adjacent ledge contact without moving the player',()=>{
 const {BedrockWorld}=require('../src/bedrock-world');
 const c=new EventEmitter();c.queue=()=>assert.fail('no network request');
 const w=new BedrockWorld(c,'1.26.60',()=>true,()=>id=>[
  {name:'air'},{name:'oak_slab',states:{type:'bottom'}},{name:'oak_slab',states:{type:'top'}},
  {name:'black_carpet'},{name:'iron_trapdoor',states:{open:'false',half:'bottom'}},
  {name:'iron_trapdoor',states:{open:'true',half:'bottom'}},{name:'stone'}
 ][id]);
 const p={x:.5,y:65.62,z:.5};c.emit('start_game',{runtime_entity_id:1n,player_position:p,dimension:0});
 for(const x of [0,-1])w.columns.set(x+',0',{x,z:0,parts:new Map([[3,{base:{ids:[0]}}]])});
 const block=(x,id)=>c.emit('update_block',{position:{x,y:63,z:0},block_runtime_id:id,layer:0});
 for(const [id,height] of [[1,.5],[2,1],[3,1/16],[4,3/16]]){
  block(0,id);assert.equal(w.support({...p,y:64.62+height}),true);
  assert.notEqual(w.support({...p,y:64.62+height+.125}),true);
 }
 block(0,5);assert.notEqual(w.support({...p,y:64.62+.1875}),true);
 block(0,0);block(-1,6);assert.equal(w.support({...p,x:.15}),true);
 assert.equal(w.support({...p,x:.31}),false);
 block(-1,0);assert.equal(w.support({...p,x:.15}),false);
 w.dispose();
});
