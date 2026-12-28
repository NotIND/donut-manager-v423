'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Transform}=require('node:stream');
const {EventEmitter,once}=require('node:events');
const {shareStream,farmBlocks}=require('../src/java-traffic');
class Vec3{
 constructor(x,y,z){Object.assign(this,{x,y,z});}
 offset(x,y,z){return new Vec3(this.x+x,this.y+y,this.z+z);}
}
function fixture(){
 const wire=new EventEmitter(),seen=[],fallback=[];
 const bot={version:'1.21.11',_client:wire,supportFeature:()=>true,
  entity:{position:new Vec3(0,64,0)},registry:{blocksByStateId:[{id:0},{id:1},{id:1},{id:2}]},
  world:{getBlockStateId:()=>1,setBlockStateId:(p,id)=>seen.push([p.x,p.y,p.z,id])}};
 function updateBlockState(pt,id){fallback.push([pt.x,pt.y,pt.z,id]);}
 bot._updateBlockState=updateBlockState;
 wire.on('block_change',packet=>{const pt=packet.location;updateBlockState(pt, packet.type);});
 wire.on('multi_block_change',p=>{for(const record of p.records){const pt=p.chunkCoordinates;updateBlockState(pt, record >> 12);}});
 return {wire,bot,seen,fallback};
}
test('Java redstone updates use the world setter and different block types keep normal handling',()=>{
 const {wire,bot,seen,fallback}=fixture(),stats={simple:0};
 const restore=farmBlocks(bot,stats);
 const location={x:-4,y:65,z:100};
 wire.emit('block_change',{location,type:2});
 wire.emit('block_change',{location,type:3});
 wire.emit('multi_block_change',{chunkCoordinates:{x:-2,y:-3,z:6},records:[(2<<12)|(3<<8)|(4<<4)|5,(3<<12)|255]});
 assert.deepEqual(seen,[[-4,65,100,2],[-29,-43,100,2]]);
 assert.deepEqual(fallback,[[-4,65,100,3],[-32,-33,111,3]]);
 assert.equal(stats.simple,2);
 restore();wire.emit('block_change',{location,type:2});assert.equal(fallback.length,3);
});
test('other versions, unknown listeners and additional block handlers retain the original path',()=>{
 for(const mode of ['version','unknown','extra']){
  const {wire,bot,seen}=fixture();
  if(mode==='version')bot.version='1.20.1';
  else if(mode==='unknown')wire.removeAllListeners('block_change');
  if(mode!=='version')wire.on('block_change',()=>{});
  const before=wire.listeners('block_change');
  const restore=farmBlocks(bot,{simple:0});
  assert.deepEqual(wire.listeners('block_change'),before);
  wire.emit('block_change',{location:new Vec3(1,2,3),type:2});assert.equal(seen.length,0);restore();
 }
});
test('Java stream yields during a play burst without losing or reordering any packet',async()=>{
 const stats={yields:0},seen=[];
 let time=0;
 const stream=new Transform({transform(buf,enc,done){time+=.5;done(null,buf);}});
 const original=stream._transform,wire={state:'play',decompressor:stream};
 const restore=shareStream(wire,stats,()=>time);
 stream.on('data',b=>seen.push(b.readUInt32LE()));
 const end=once(stream,'end');
 for(let i=0;i<73812;i++){const b=Buffer.alloc(4);b.writeUInt32LE(i);stream.write(b);}
 stream.end();await new Promise(setImmediate);
 assert.ok(seen.length>0&&seen.length<73812);
 await end;restore();assert.equal(stream._transform,original);
 assert.equal(seen.length,73812);assert.ok(stats.yields>0);
 assert.ok(seen.every((v,i)=>v===i));
});
test('a deferred Java transform completes once on shutdown and preserves errors',async()=>{
 const stats={yields:0};let now=0;
 const stream=new Transform({transform(b,enc,done){now+=10;done(null,b);}});
 const restore=shareStream({state:'play',splitter:stream},stats,()=>now);
 let calls=0;stream.resume();stream.write(Buffer.from([1]),()=>calls++);
 restore();await new Promise(setImmediate);assert.equal(calls,1);stream.end();
 const broken=new Transform({transform(b,enc,done){done(Error('bad stream'));}});
 const err=once(broken,'error');
 shareStream({state:'play',decompressor:broken},stats);broken.write(Buffer.alloc(1));
 assert.match((await err)[0].message,/bad stream/);
});
