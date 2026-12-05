const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const calls=[];
function node(label) {
  return { label, gain:{value:1,cancelScheduledValues(){},setValueAtTime(v){this.value=v;}},delayTime:{value:0},
    connect(...args){calls.push(['connect',label,...args]);return args[0];},
    disconnect(...args){calls.push(['disconnect',label,...args]);} };
}
class Context {
  state='running';currentTime=1;destination=node('destination');
  createMediaElementSource(){return node('element');}
  createGain(){return node('gain'+calls.length);}
  createDelay(){return node('delay'+calls.length);}
  close(){throw Error('Patch must never close Pear AudioContext');}
}
const timers=new Map();let serial=0;
const video={tagName:'VIDEO',volume:0.4,muted:false,paused:false,ended:false,handlers:new Map(),
  addEventListener(k,v){this.handlers.set(k,v);},removeEventListener(k){this.handlers.delete(k);},
  captureStream(){throw Error('Live capture must not be used');}};
const state={active:false};
const sandbox={WeakMap,Set,Object,Reflect,window:{AudioContext:Context},state,output:undefined,
  cancelActive:undefined,document:{querySelector:()=>({querySelector:()=>video,classList:{contains:()=>false},getVideoData:()=>({video_id:'next'})})},
  setInterval(fn){timers.set(++serial,fn);return serial;},clearInterval(id){timers.delete(id);}};
vm.createContext(sandbox);
const payload=fs.readFileSync(require('node:path').join(__dirname,'..','support','pear-gapless-renderer.js'),'utf8');
const a=payload.indexOf('  const nativeGraphs');const b=payload.indexOf('  let lastVideo',a);
assert.ok(a>=0&&b>a);
vm.runInContext(payload.slice(a,b),sandbox);
const ctx=new Context();const source=ctx.createMediaElementSource(video);
const rear=node('rear');
assert.equal(source.connect(ctx.destination),ctx.destination);
source.connect(rear,0,2);
assert.equal(calls.filter(c=>c[0]==='connect'&&c[1]==='element').length,1);
const rawDestination=calls.find(c=>c[0]==='connect'&&c[1]==='element')[2];
assert.notEqual(rawDestination,ctx.destination);
assert.ok(calls.some(c=>c[0]==='connect'&&c[1]!=='element'&&c[2]===ctx.destination));
assert.ok(calls.some(c=>c[0]==='connect'&&c[1]!=='element'&&c[2]===rear&&c[3]===0&&c[4]===2));
source.disconnect(rear);
assert.ok(calls.some(c=>c[0]==='disconnect'&&c[1]!=='element'&&c[2]===rear));
const output=sandbox.makeOutput(video,ctx);sandbox.output=output;output.setTrack('next');
assert.equal(output.ctx,ctx);assert.equal(output.master.gain.value,0.4);
assert.equal(video.muted,false);
output.internalSeek=true;video.handlers.get('seeking')({type:'seeking'});
assert.equal(timers.size,1);
output.internalSeek=false;video.handlers.get('seeking')({type:'seeking'});
assert.equal(timers.size,0);assert.equal(ctx.state,'running');
assert.equal(output.gate.gain.value,1);assert.equal(output.delay.delayTime.value,0);
assert.equal(sandbox.output,undefined);assert.equal(video.muted,false);
console.log('Native context, forwarded front/rear connections, original disconnect and safe cleanup passed; no capture or context closure.');
