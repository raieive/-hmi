export const board = { width: 440, height: 116 };
export const lanes = [26, 104, 182, 260, 338, 414];
export const top = 16;
export const bottom = 100;

export type Position = { x: number; y: number; angle: number };
type Phase = "idle" | "homing" | "cleaning" | "done" | "estop" | "offline";
type State = {
  phase: Phase;
  connected: boolean;
  position: Position | null;
  water: number;
  rows: number;
  tick: number;
  spraying: boolean;
};
export type Event = { type: "home" | "start" | "stop" | "tick" | "estop" |
  "reset" | "connection" | "forward" | "backward" | "left" | "right" };

export const initial: State = {
  phase: "idle", connected: true, position: null, water: 72, rows: 0,
  tick: 0, spraying: false,
};

export function atStart(position: Position | null): boolean {
  return position?.x === lanes[0] && position?.y === top && position?.angle === 90;
}

const origin: Position = { x: lanes[0], y: top, angle: 90 };
const stepsPerLane = 10;

export function simulate(state: State, event: Event): State {
  const stop = { ...state, spraying: false };
  if (event.type === "connection") {
    return { ...stop, connected: !state.connected, position: null,
      phase: state.phase === "estop" ? "estop" : state.connected ? "offline" : "idle" };
  }
  if (event.type === "estop") {
    return state.connected ? { ...stop, phase: "estop", position: null } : state;
  }
  if (!state.connected) return state;
  if (state.phase === "estop") {
    return event.type === "reset" ? { ...initial, water: state.water } : state;
  }
  const busy = state.phase === "homing" || state.phase === "cleaning";
  switch (event.type) {
    case "home":
      return busy ? state : { ...stop, phase: "homing", position: null };
    case "start":
      return busy || !atStart(state.position) ? state :
        { ...stop, phase: "cleaning", position: origin, tick: 0, rows: 0 };
    case "stop":
      return { ...stop, phase: "idle" };
    case "tick": {
      if (state.phase === "homing") return { ...stop, phase: "idle", position: origin };
      if (state.phase !== "cleaning") return state;
      const lane = Math.floor(state.tick / (stepsPerLane + 1));
      const step = state.tick % (stepsPerLane + 1) + 1;
      const downward = lane % 2 === 0;
      if (step > stepsPerLane) {
        return { ...stop, tick: state.tick + 1,
          position: { x: lanes[lane + 1], y: downward ? bottom : top, angle: 0 } };
      }
      const y = (downward ? top : bottom) + (downward ? 1 : -1) *
        (bottom - top) * step / stepsPerLane;
      const rows = step === stepsPerLane ? lane + 1 : lane;
      const done = rows === lanes.length;
      const spraying = !done && step < stepsPerLane &&
        (state.tick + 1) % 6 === 0 && state.water > 0;
      return { ...state, tick: state.tick + 1, rows,
        phase: done ? "done" : "cleaning", spraying,
        water: Math.max(0, state.water - (spraying ? 1 : 0)),
        position: { x: lanes[lane], y, angle: downward ? 90 : -90 } };
    }
    case "forward":
    case "backward":
    case "left":
    case "right": {
      if (busy || !state.position) return state;
      const { x, y, angle } = state.position;
      if (event.type === "left" || event.type === "right") {
        return { ...stop, phase: "idle",
          position: { x, y, angle: (angle + (event.type === "left" ? -90 : 90) + 360) % 360 } };
      }
      const distance = event.type === "forward" ? 8 : -8;
      const radians = angle * Math.PI / 180;
      return { ...stop, phase: "idle", position: {
        x: Math.min(board.width - 8, Math.max(8, x + Math.cos(radians) * distance)),
        y: Math.min(board.height - 8, Math.max(8, y + Math.sin(radians) * distance)),
        angle,
      } };
    }
    default:
      return state;
  }
}
