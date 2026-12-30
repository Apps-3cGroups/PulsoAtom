import test from 'node:test';
import assert from 'node:assert/strict';
import { pausedTrial } from './probe-paused-models.mjs';
import { automationConfiguration } from '../api/src/automation-configuration.js';

function fixture({busy=false,paused=true,lock=1,fail=false,slow=false,changed=false}={}) {
  const settings={version:44,automation:{...automationConfiguration(),enabled:true,paused},automationHistory:[{authorId:'pulso-ops-model-probe'}]};
  let sends=0,retired=0,released=0,clock=0,active=0;
  const db={async query({sql}) {
    assert.match(sql,/^SELECT/);
    if(sql.includes('GET_LOCK')) return [[{acquired:lock}]];
    if(sql.includes('RELEASE_LOCK')) { assert.equal(active,0);released++; return [[]]; }
    if(sql.includes('IS_USED_LOCK')) return [busy||changed&&sends>0?[]:[{}]];
    if(sql.includes('portal_settings')) return [[{payload:settings}]];
    if(sql.includes('catalog_items')) return [[{payload:{id:'flag',active:true,type:'Flag',method:'IA'}}]];
    return [[]];
  }};
  const makeRegistry=({fetchImpl})=>{
    const r={forState:()=>r,withRuntime:()=>r,resolve(id){
      const model=id==='clef-local'?'clef-flash':'gemma-local';
      return {provider:'gateway',model,evaluator:{async evaluate(){
        await fetchImpl('synthetic',{body:JSON.stringify({method:'POST',path:'/v1/chat/completions'})});
        return {model,results:[{variableId:'flag',value:0,status:'evaluado'}]};
      }}};
    }};
    return r;
  };
  return {db,makeRegistry,now:()=>clock,atom:{ingestionBusy:async()=>false},replace:async()=>{retired++;},
    send:async()=>{active++;sends++;await new Promise(r=>setTimeout(r,5));active--;
      if(slow) clock+=41000;
      return Response.json({ok:!fail,upstream_status_code:fail?503:200});},
    counts:()=>({sends,retired,released})};
}

test('manual test requires an explicit pause, idle queue and recovery lock',async()=>{
  for(const opt of [{busy:true},{paused:false},{lock:0}]) {
    const f=fixture(opt);
    await assert.rejects(pausedTrial(f),/probe stopped/);
    assert.deepEqual(f.counts(),{sends:0,retired:0,released:opt.lock===0?0:1});
  }
});
test('manual probe replaces waiting test once and runs at most one call per model',async()=>{
  const f=fixture(), report=await pausedTrial(f);
  assert.equal(report.state,'compared');
  assert.equal(report.peak,2);
  assert.deepEqual(f.counts(),{sends:4,retired:1,released:1});
});
test('manual probe stops after upstream errors, slow responses and resumption',async()=>{
  for(const [key,reason] of [['fail','UPSTREAM_ERROR'],['slow','HIGH_LATENCY'],['changed','QUEUE_CHANGED']]) {
    const f=fixture({[key]:true});
    const report=await pausedTrial(f);
    assert.equal(report.state,'stopped');
    assert.equal(report.reason,reason);
    assert.deepEqual(f.counts(),{sends:1,retired:1,released:1});
  }
});
