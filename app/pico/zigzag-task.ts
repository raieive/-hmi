// ToF＋時間 Z 字任務：韌體 timed_cleaning_task.h 的 TypeScript 版本，行為須與 C++ 一致。
// 模擬模式（demo-link.ts）與測試（tests/zigzag-task.test.mjs）共用。此檔不 import 其他模組，可直接用 node --test 載入。

// pauseMs：到邊流程每個動作之間停車觀察 1 秒（TimedCleaningTask::pause_ms）；轉彎後重測也停這麼久。
export const triggerMm = 250, pauseMs = 1000, settleMs = pauseMs, straightLimitMs = 180000, cycleMs = 40;
export type Motion = "stop" | "forward" | "right" | "left";
export const phaseCode = {
  idle: 0, straight: 1, right: 2, checkRight: 3, left: 4, checkLeft: 5, blocked: 6, complete: 7, fault: 8,
  shift: 9, secondRight: 10, secondLeft: 11, checkSecond: 12, around: 13, checkAround: 14, transit: 15,
} as const;
export type SimPhase = keyof typeof phaseCode;
type Purpose = "first" | "tryOpposite" | "second" | "reverse" | "enterRow" | "startSearch";

// timed_cleaning_task.h 的 TypeScript 版本（行為須與 C++ 一致，測試也用它驗證 Z 字流程）。
export class TimedTask {
  config = { segmentMs: 0, turn90Ms: 1000, shiftMs: 1000 };
  phase: SimPhase = "idle";
  planned = 0;
  completed = 0;
  sweep = 0;
  private purpose: Purpose = "first";
  private directionKnown = false;
  private turnRight = true;
  private searchRight = true;
  private searchQuarters = 0;
  private since = 0;
  private driving = false;      // 噴水週期：上一週期馬達是否在動。
  private drivingSince = 0;
  private hold = false;  // 目前階段開始前的停頓尚未結束。

  valid() { return this.config.turn90Ms > 0 && this.config.shiftMs > 0; }

  // 出發時前方 ≤ 250 mm（起點貼著邊框）：先原地轉向淨空的方向，再開始直行。
  start(lanes: number, now: number, front = 0, back = 0, left = 0, right = 0) {
    if (!this.valid() || lanes < 1 || lanes > 64) return false;
    this.completed = 0;
    this.sweep = 0;
    this.purpose = "first";
    this.directionKnown = false;
    this.turnRight = true;
    this.planned = lanes;
    if (!front || front > triggerMm) {
      this.enter("straight", now);
    } else if (back > triggerMm) {
      this.searchRight = true;
      this.searchQuarters = 2;
      this.turn("around", "startSearch", now);
    } else if (left && right && (left > triggerMm || right > triggerMm)) {
      this.searchRight = right >= left;
      this.searchQuarters = 1;
      this.turn(this.searchRight ? "right" : "left", "startSearch", now);
    } else {
      this.searchRight = true;
      this.searchQuarters = 1;
      this.turn("right", "startSearch", now);
    }
    return true;
  }

  private enter(next: SimPhase, now: number) {
    this.phase = next;
    this.since = now;
    this.hold = false;
  }

  // pause：從行進中直接轉彎時先停 pauseMs（轉彎後的重測已含停頓，不再重複）。
  private turn(next: SimPhase, purpose: Purpose, now: number, pause = false) {
    this.purpose = purpose;
    this.enter(next, now);
    this.hold = pause;
  }

  step(now: number, front: number, left: number, right: number, stopped: boolean): Motion {
    if (this.hold) {  // 動作前停 1 秒，計時從停頓結束後開始。
      if (now - this.since < pauseMs) return "stop";
      this.hold = false;
      this.since = now;
    }
    const elapsed = now - this.since;
    const c = this.config;
    switch (this.phase) {
      case "straight": {
        if (!front || elapsed >= straightLimitMs) break;
        const laneEnd = front <= triggerMm || (c.segmentMs > 0 && elapsed >= c.segmentMs);
        if (!laneEnd) return "forward";
        this.completed++;
        if (this.completed >= this.planned) {
          this.enter("complete", now);
          return "stop";
        }
        if (!this.directionKnown && left && right) {
          if (left <= triggerMm && right <= triggerMm) { this.enter("blocked", now); return "stop"; }
          this.turnRight = right >= left;
        }
        this.turn(this.turnRight ? "right" : "left", "first", now, true);
        return "stop";
      }
      case "right": case "left": case "secondRight": case "secondLeft": case "around": {
        const duration = this.phase === "around" ? 2 * c.turn90Ms : c.turn90Ms;
        if (elapsed >= duration) {
          this.enter(this.phase === "right" ? "checkRight" : this.phase === "left" ? "checkLeft" :
            this.phase === "around" ? "checkAround" : "checkSecond", now);
          return "stop";
        }
        return this.phase === "left" || this.phase === "secondLeft" ? "left" : "right";
      }
      case "checkRight": case "checkLeft": case "checkSecond": case "checkAround":
        if (elapsed < settleMs) return "stop";
        if (!stopped || !front) break;
        this.decide(front > triggerMm, now);
        return "stop";
      case "shift":
        if (!front) break;
        if (front <= triggerMm || elapsed >= c.shiftMs) {
          this.turn(this.turnRight ? "secondRight" : "secondLeft", "second", now, true);
          return "stop";
        }
        return "forward";
      case "transit":
        if (!front || elapsed >= straightLimitMs) break;
        if (front > triggerMm) return "forward";
        this.startSecondSweep(now);
        return "stop";
      default:
        return "stop";
    }
    this.phase = "fault";
    return "stop";
  }

  private decide(clear: boolean, now: number) {
    switch (this.purpose) {
      case "first":
        if (clear) { this.directionKnown = true; this.enter("shift", now); }
        else if (!this.directionKnown) { this.turnRight = !this.turnRight; this.turn("around", "tryOpposite", now); }
        else if (this.sweep === 0) this.turn("around", "reverse", now);
        else this.enter("complete", now);
        break;
      case "tryOpposite":
        if (clear) { this.directionKnown = true; this.enter("shift", now); }
        else this.enter("blocked", now);
        break;
      case "second":
        this.turnRight = !this.turnRight;
        this.enter(clear ? "straight" : "blocked", now);
        break;
      case "reverse":
        this.enter(clear ? "transit" : "complete", now);
        break;
      case "enterRow":
        this.enter(clear ? "straight" : "blocked", now);
        break;
      case "startSearch":
        if (clear) this.enter("straight", now);
        else if (this.searchQuarters < 3) {
          this.searchQuarters++;
          this.turn(this.searchRight ? "right" : "left", "startSearch", now);
        } else this.enter("blocked", now);
        break;
    }
  }

  // 回程到另一端邊緣：轉入該行開始第二趟，一路清到邊緣為止（不計算行數）。
  private startSecondSweep(now: number) {
    this.sweep = 1;
    this.turnRight = !this.turnRight;
    this.turn(this.turnRight ? "secondRight" : "secondLeft", "enterRow", now, true);
  }

  resume(now: number, front: number, stopped: boolean) {
    if (this.phase !== "blocked" || !front || front <= triggerMm || !stopped) return false;
    this.enter("straight", now);
    return true;
  }

  // 與韌體 TimedCleaningTask::pump() 相同：馬達確定在動才噴，每段移動一開始就噴，開 2 秒、關 2 秒；
  // driving = false（停頓、停車）時關泵，下一段移動重新從「開」開始。
  pump(now: number, driving: boolean) {
    if (!driving) { this.driving = false; return false; }
    if (!this.driving) { this.driving = true; this.drivingSince = now; }
    return (now - this.drivingSince) % 4000 < 2000;
  }
}
