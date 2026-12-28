'use strict';
// The root-owned broker publishes the count after provisioning a directory.
// Older VPS installs keep all five original workers without a broker update.
const fs=require('node:fs');
const MIN=5,MAX=32;
function valid(n){return Number.isInteger(n)&&n>=1&&n<=MAX;}
function capacity(file='/etc/donut-vpn/worker-count'){
 let raw;
 try{raw=fs.readFileSync(file,'utf8').trim();}
 catch(e){if(e.code==='ENOENT')return {count:MIN,max:MIN};throw e;}
 const count=Number(raw);
 if(!valid(count)||count<MIN||String(count)!==raw)throw Error('Invalid VPN worker count. Check the VPN service setup.');
 return {count,max:MAX};
}
module.exports={capacity,valid,MIN,MAX};
