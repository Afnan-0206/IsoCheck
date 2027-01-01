// Browser input validation for the int64 JSONL checker. The browser restricts
// numbers to safe integers so that visual evidence cannot silently lose precision.
export const MAX_BYTES = 1024 * 1024;
export const MAX_EVENTS = 2000;
export function inspectHistory(raw) {
  if (new TextEncoder().encode(raw).length > MAX_BYTES) throw new Error('History exceeds the 1 MiB browser limit. Use the CLI for larger traces.');
  const pending = new Map(), lastTimes = new Map(), transactions = [], lines = [];
  let previousIndex;
  let events = 0;
  for (const [i, original] of raw.split(/\r?\n/).entries()) {
    const line = original.trim();
    if (!line || line.startsWith('#')) continue;
    const fail = message => { throw new Error('Line ' + (i + 1) + ': ' + message); };
    let e;
    try { e = JSON.parse(line); } catch { fail('Malformed JSON.'); }
    if (!e || typeof e !== 'object' || Array.isArray(e)) fail('Expected an event object.');
    if (!['index','process','time'].every(k => Number.isSafeInteger(e[k]))) fail('index, process and time must be safe integers; use the CLI for larger integers.');
    if (previousIndex !== undefined && e.index <= previousIndex) fail('Indices must be unique and strictly increasing.');
    previousIndex = e.index;
    if (lastTimes.has(e.process) && e.time < lastTimes.get(e.process)) fail('Process time goes backwards.');
    lastTimes.set(e.process,e.time);
    if (!['invoke','ok','fail','info'].includes(e.type) || e.f !== 'txn') fail('Expected a txn event with invoke, ok, fail or info type.');
    if (!Array.isArray(e.value) || (e.type === 'invoke' && !e.value.length)) fail('Expected at least one micro-operation.');
    for (const op of e.value) {
      if (!Array.isArray(op) || op.length !== 3 || !Number.isSafeInteger(op[1])) fail('Expected [operation, integer key, value].');
      if (op[0] === 'append') { if (!Number.isSafeInteger(op[2])) fail('Append value must be a safe integer.'); }
      else if (op[0] === 'r') { if (op[2] !== null && !(Array.isArray(op[2]) && op[2].every(Number.isSafeInteger))) fail('Read value must be null or an integer array.'); }
      else fail('Unsupported micro-operation: only append and r are supported.');
    }
    if (++events > MAX_EVENTS) fail('Too many events for the browser. Use the CLI.');
    lines.push(JSON.stringify(e));
    if (e.type === 'invoke') {
      if (pending.has(e.process)) fail('Another invocation is still pending for this process.');
      pending.set(e.process,e);
    } else {
      const start = pending.get(e.process);
      if (!start) fail('Completion has no matching invocation.');
      if (e.time < start.time) fail('Completion precedes invocation.');
      if (e.value.length > start.value.length || (e.type === 'ok' && start.value.length !== e.value.length) || e.value.some((op,j) => op[0] !== start.value[j][0] || op[1] !== start.value[j][1] || (op[0] === 'append' && op[2] !== start.value[j][2]))) fail('Invocation and completion operations differ.');
      pending.delete(e.process);
      transactions.push({id:e.index,process:e.process,startTime:start.time,endTime:e.time,outcome:e.type,ops:e.value.map(([op,key,val])=>({op:op==='r'?'read':op,key,val}))});
    }
  }
  // The checker returns a structured inconclusive verdict for empty,
  // interrupted, failed-only, and unknown-outcome traces.
  return {raw:lines.join('\n'),transactions};
}

export function witnessEdges(anomalies = []) {
  const edges = [];
  for (const a of anomalies) {
    if (typeof a.cycle !== 'string') continue;
    const first = /^T(-?\d+)/.exec(a.cycle);
    if (!first) continue;
    let from = Number(first[1]);
    for (const match of a.cycle.matchAll(/ -\[(ww|wr|rw) on key (-?\d+)\]-> T(-?\d+)/g)) {
      const to=Number(match[3]);
      if (Number.isSafeInteger(from) && Number.isSafeInteger(to)) edges.push({from,to,type:match[1],key:Number(match[2]),isCycle:true});
      from=to;
    }
  }
  return edges;
}
