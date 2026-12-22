// 從 stdin 讀入 host_tests --trace，逐個 40 ms 週期比對狀態與輸出。
import assert from "node:assert/strict";
import {createInterface} from "node:readline";
import {TimedTask,phaseCode} from "../app/pico/zigzag-task.ts";

let cases=0, ticks=0;
const task=new TimedTask();
task.config={segmentMs:0,turn90Ms:1000,shiftMs:1400};
for await (const line of createInterface({input:process.stdin})) {
  if (!line.trim()) continue;  // PowerShell 管線可能在檔尾補空白行。
  const [kind,...rest]=line.trim().split(" ");
  const values=rest.map(Number);
  if(kind==="S"){
    if(cases) assert.equal(task.phase,"complete");
    const [front,back,left,right,first]=values;
    assert.ok(task.start(64,0,front,back,left,right));
    assert.equal(phaseCode[task.phase],first);
    cases++;
  }else{
    assert.equal(kind,"T");
    const [ms,front,left,right,stopped,motion,phase,count,sweep,spray]=values;
    const result=task.step(ms,front,left,right,!!stopped);
    assert.deepEqual([result,phaseCode[task.phase],task.completed,task.sweep,+task.spray(ms)],
      [["stop","forward","right","left"][motion],phase,count,sweep,spray],`case ${cases}, ${ms} ms`);
    ticks++;
  }
}
assert.equal(task.phase,"complete");
assert.equal(cases,5);
console.log(`PASS: ${cases} boards / ${ticks} cycles`);
