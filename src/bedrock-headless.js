'use strict';
// The nine supported minecraft-data schemas agree on these primary-client
// packet IDs and prefixes. Other headers, including split screen, go to the
// normal decoder. No authentication, terrain or player movement packets here.
const {SUPPORTED}=require('./bedrock');
const names=[];
Object.assign(names,{
 5:'disconnect',13:'add_entity',14:'remove_entity',15:'add_item_entity',
 18:'move_entity',21:'update_block',25:'level_event',26:'block_event',
 27:'entity_event',29:'update_attributes',39:'set_entity_data',40:'set_entity_motion',
 86:'play_sound',110:'update_block_synced',111:'move_entity_delta',
 115:'network_stack_latency',118:'spawn_particle_effect',123:'level_sound_event',
 172:'update_subchunk_blocks'
});
const world=new Set([13,14,15,18,21,26,39,40,110,111,172]);
// Validate a canonical unsigned varint64 without rounding or allocating an
// object per mob. Verify the entire ID even when the first byte differs.
function endID(b,i,end){
 const first=i;
 for(;i<end&&i-first<10;i++){
  const x=b[i];
  if(x<128)return (i>first&&!x)||(i-first===9&&x>1)?0:i+1;
 }
 return 0;
}
function encodeID(value){
 if(typeof value==='number'&&!Number.isSafeInteger(value))return null;
 try{
  let x=BigInt(value);
  if(x<=0n||x>0xffffffffffffffffn)return null;
  const a=[];
  while(x>=128n){a.push(Number(x&127n)|128);x>>=7n;}
  a.push(Number(x));return a;
 }catch{return null;}
}
function remote(b,start,end,own,tail){
 if(!own||b[start]===0)return false;
 const stop=endID(b,start,end);
 if(!stop||stop+tail>end)return false;
 if(stop-start!==own.length)return true;
 for(let i=0;i<own.length;i++)if(b[start+i]!==own[i])return true;
 return false;
}
// The marker layer only reads unique ID, runtime ID, type, position and
// yaw. Use its exact fields, in FIFO order, without decoding mob equipment,
// attributes and NBT. For unusual IDs and layouts use the library instead.
function smallID(b,start,end,signed){
 if(!end||end-start>5)return null;
 let v=0;
 for(let i=end-1;i>=start;i--)v=v*128+(b[i]&127);
 return signed?(v%2?-(v+1)/2:v/2):v;
}
function marker(c,view,b,own){
 const id=b[0],name=names[id];
 if(!view||!view.ownsMarker?.(name)||c.listenerCount(name)!==1)return false;
 const end=b.length;
 let i=endID(b,1,end);
 if(!i)return false;
 let unique;
 if(id!==18){
  unique=smallID(b,1,i,true);
  if(unique===null)return false;
  if(id===14){
   if(i!==end)return false;
   view.removeActor(view.actorIds.get(String(unique)));return true;
  }
 }
 const start=id===18?1:i;
 if(!remote(b,start,end,own,id===18?16:34))return false;
 i=endID(b,start,end);
 const rid=smallID(b,start,i,false);
 if(rid===null)return false;
 let type;
 if(id===13){
  const length=b[i++];
  if(!length||length>127||i+length+32>end)return false;
  type=b.toString('utf8',i,i+length);i+=length;
 }else{
  if(i+16!==end)return false;
  i++; // flags
 }
 const position={x:b.readFloatLE(i),y:b.readFloatLE(i+4),z:b.readFloatLE(i+8)};
 const yaw=id===13?b.readFloatLE(i+28):undefined;
 view.actor({runtime_id:rid,unique_id:unique,position,yaw},type);
 return true;
}
// Bedrock UpdateBlock carries six VarInts. Up to 1.26.0 the Y field
// used a plain VarInt; later versions use ZigZag on all three axes.
// Parse into one reusable scratch buffer. Do not mutate terrain until
// every field and length has been validated. Fall back to the codec for
// another consumer or any layout we do not recognize.
function blocks(c,version,view){
 if(!view?.blockListener||typeof view.setBlock!=='function')return null;
 const fields=new Uint32Array(6);
 const zigY=version!=='1.21.130'&&version!=='1.26.0';
 const signed=n=>(n>>>1)^-(n&1);
 return function apply(b,i,end){
  if(end-i<6||end-i>30||view.closed||c.listenerCount('update_block')!==1||
     c.listenerCount('update_block',view.blockListener)!==1)return false;
  for(let field=0;field<6;field++){
   let value=0,shift=0;
   for(;;){
    if(i===end)return false;
    const byte=b[i++];
    if(shift===28&&byte>15)return false;
    value|=(byte&127)<<shift;
    if(byte<128){if(!byte&&shift)return false;break;}
    shift+=7;
   }
   fields[field]=value;
  }
  if(i!==end||fields[5]>1)return false;
  const x=signed(fields[0]),y=zigY?signed(fields[1]):fields[1]|0,z=signed(fields[2]);
  if(Math.abs(x)>=33554432||Math.abs(z)>=33554432||Math.abs(y)>=33554432)return false;
  view.setBlock(x,y,z,fields[3],fields[5]);
  return true;
 };
}
function headless(c,version,entity,view){
 if(!SUPPORTED.includes(version))return null;
 let own=encodeID(entity);
 // On a new start_game the previous identifier is no longer authoritative.
 // Suspend shortcuts as soon as that packet enters the FIFO.
 return {
  block:blocks(c,version,view),
  player(value){own=encodeID(value);},
  skip(id,b,start,end){
   switch(id){
    case 15:{ // item drop is distinct from inventory content/transactions
     const i=endID(b,start,end);
     return i!==0&&remote(b,i,end,own,27)&&!c.listenerCount(names[id]);
    }
    case 39:case 40:case 111:
     return remote(b,start,end,own,id===39?4:id===40?13:2)&&!c.listenerCount(names[id]);
    case 25:case 86:case 118:case 123:
     return end-start>=12&&!c.listenerCount(names[id]);
    default:return false;
   }
  },
  marker:b=>marker(c,view,b,own)
 };
}
module.exports={headless,names,world};
