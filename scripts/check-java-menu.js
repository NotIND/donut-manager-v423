'use strict';
// Host-side check against the actual installed Java serializer and NBT encoder.
const assert=require('node:assert/strict');const {createRequire}=require('node:module');const C=require('../src/custom-click');
try{const req=createRequire(require.resolve('mineflayer/package.json'));const protocol=req('minecraft-protocol');const serializer=protocol.createSerializer({state:'play',isServer:false,version:'1.21.11'});// Exercise the installed Mineflayer settings writer without opening a connection.
 // Verify that the installed protocol supplies no second listener or
 // independent timer when the manager owns keepalive replies.
 {
  const {EventEmitter}=require('node:events'),path=require('node:path');
  const wire=new EventEmitter(),b=new EventEmitter();b._client=wire;
  const keep=require(path.join(path.dirname(req.resolve('minecraft-protocol/package.json')),'src/client/keepalive.js'));
  keep(wire,{keepAlive:false});assert.equal(wire.listenerCount('keep_alive'),0);
  const sent=[];
  wire.write=(name,params)=>sent.push(serializer.createPacketBuffer({name,params}));
  const h=require('../src/java-traffic').attach({now:Date.now,drop:()=>assert.fail('write failed')},{client:b},()=>true);
  const challenge=-9007199254740993n;
  wire.emit('keep_alive',{keepAliveId:challenge});
  assert.equal(sent.length,1);assert.equal(sent[0].readBigInt64BE(sent[0].length-8),challenge);
  h.dispose();assert.equal(wire.listenerCount('keep_alive'),0);
  console.log('Java keepalive check passed. One response preserved the 64-bit ID.');
 }
 const turn=require('../src/head').lookPacket({yaw:-179,pitch:25},{onGround:true});
 const look=protocol.createDeserializer({state:'play',isServer:true,version:'1.21.11'}).parsePacketBuffer(
  serializer.createPacketBuffer({name:'look',params:turn})).data;
 assert.equal(look.name,'look');assert.equal(look.params.yaw,-179);assert.equal(look.params.pitch,25);
 assert.ok(look.params.flags.onGround);assert.ok(!look.params.flags.hasHorizontalCollision);
 console.log('Java 1.21.11 orientation-only turn round-tripped.');
 const fake={_client:{on(){},write(name,params){
  assert.equal(name,'settings');assert.equal(params.viewDistance,32);
  const bytes=serializer.createPacketBuffer({name,params});
  const decoded=protocol.createDeserializer({state:'play',isServer:true,version:'1.21.11'}).parsePacketBuffer(bytes).data;
  assert.equal(decoded.name,'settings');assert.equal(decoded.params.viewDistance,32);
  console.log('Java 1.21.11 view distance 32 round-tripped.');
 }}};
 req('./lib/plugins/settings')(fake,{viewDistance:12});fake.setSettings({viewDistance:32});
 const c={serializer,writeRaw(){throw Error('No network send permitted in codec check');}};const payload={type:'compound',value:{enabled:{type:'byte',value:1}}};const actual=C.anonymous(payload);assert.deepEqual(actual,Buffer.from([10,1,0,7,101,110,97,98,108,101,100,1,0]));const id='example:click';const b=C.packet(c,id,payload);assert.ok(b.subarray(-(actual.length+1)).equals(Buffer.concat([C.varint(actual.length),actual])));const empty=C.packet(c,id,null);assert.deepEqual(empty.subarray(-2),Buffer.from([1,0]));console.log('Java 1.21.11 callback packet ID, anonymous NBT and length prefix checked; no packets sent.');}catch(e){console.error('Java menu codec check failed:',e.message);process.exitCode=1;}
