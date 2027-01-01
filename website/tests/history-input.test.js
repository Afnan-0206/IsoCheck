import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectHistory, witnessEdges, MAX_BYTES } from '../src/history-input.js';
import { samples } from '../src/samples.js';

test('all built-in examples validate and retain completion indices', () => {
  for (const sample of samples) {
    const trace=inspectHistory(sample.content);
    const parsed=trace.raw.split('\n').map(JSON.parse);
    assert.ok(trace.transactions.length);
    for (const item of trace.transactions) assert.ok(parsed.some(e=>e.index===item.id && e.type===item.outcome));
  }
});
test('reject malformed, comment-only, incomplete, unmatched, duplicate and imprecise input', () => {
  const first=JSON.parse(samples[0].content.split('\n')[0]);
  const complete={...first,type:'ok',index:1,time:100};
  const lines=(...items)=>items.map(JSON.stringify).join('\n');
  for (const input of ['{',lines(complete),lines(first,first),lines({...first,index:9007199254740992}),lines(first,{...complete,value:[['append',99,42]]}), 'x'.repeat(MAX_BYTES+1)]) assert.throws(()=>inspectHistory(input));
});
test('normalizes whitespace and preserves checker witness completion IDs', () => {
 const trace=inspectHistory('\n  # comment\n'+samples[0].content+'\n');
 assert.equal(trace.transactions[0].id,1);
 assert.deepEqual(witnessEdges([{cycle:'T1 -[ww on key 2]-> T3 -[wr on key 1]-> T1'}]),[
 {from:1,to:3,type:'ww',key:2,isCycle:true},{from:3,to:1,type:'wr',key:1,isCycle:true}]);
});

test('actual bundled WebAssembly checker returns expected verdicts and witness IDs', async () => {
  const fs=await import('node:fs');
  const vm=await import('node:vm');
  const binary=fs.readFileSync(new URL('../public/wasm/isocheck.wasm',import.meta.url));
  const sandbox={console,WebAssembly,TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,performance,setTimeout,clearTimeout,fetch:async()=>new Response(binary,{headers:{'Content-Type':'application/wasm'}})};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(new URL('../public/wasm/isocheck.js',import.meta.url),'utf8'),sandbox);
  const engine=await sandbox.createIsoCheck({});
  for (const sample of samples) {
    const trace=inspectHistory(sample.content);
    const result=JSON.parse(engine.check_history(trace.raw));
    assert.equal(result.valid,['clean','concurrent-4'].includes(sample.id),sample.id);
    assert.equal(result.stats.ok,trace.transactions.filter(t=>t.outcome==='ok').length);
    const ids=new Set(trace.transactions.map(t=>t.id));
    for (const edge of witnessEdges(result.anomalies)) assert.ok(ids.has(edge.from)&&ids.has(edge.to));
  }
});

test('incomplete and uncertain traces remain distinguishable from anomalies', async () => {
  const fs=await import('node:fs');
  const vm=await import('node:vm');
  const binary=fs.readFileSync(new URL('../public/wasm/isocheck.wasm',import.meta.url));
  const sandbox={console,WebAssembly,TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,performance,setTimeout,clearTimeout,fetch:async()=>new Response(binary,{headers:{'Content-Type':'application/wasm'}})};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(new URL('../public/wasm/isocheck.js',import.meta.url),'utf8'),sandbox);
  const engine=await sandbox.createIsoCheck({});
  const invoke={index:0,type:'invoke',process:0,f:'txn',value:[['append',1,10]],time:10};
  const complete={...invoke,index:1,type:'ok',time:20};
  const lines=(...items)=>items.map(JSON.stringify).join('\n');
  for (const raw of ['',lines(invoke),lines(invoke,{...complete,type:'info',value:[]}),lines(invoke,{...complete,type:'fail',value:[]})]) {
    const result=JSON.parse(engine.check_history(inspectHistory(raw).raw));
    assert.equal(result.status,'inconclusive');
    assert.equal(result.valid,false);
    assert.deepEqual(result.anomalies,[]);
  }
  for (const raw of [lines(complete),lines(invoke,invoke),lines(invoke,{...complete,time:5})]) {
    assert.throws(()=>inspectHistory(raw));
    const result=JSON.parse(engine.check_history(raw));
    assert.equal(result.status,'invalid-input');
    assert.equal(result.valid,false);
  }
});
