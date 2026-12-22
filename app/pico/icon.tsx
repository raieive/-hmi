const paths = {
  bluetooth: "m6 7 12 10-6 5V2l6 5L6 17",
  file: "M14 2H5v20h14V7l-5-5v5h5 M12 18v-7m-3 3 3-3 3 3",
  link: "M9 15l6-6M8 9l-3 3a5 5 0 0 0 7 7l3-3m-6-8 3-3a5 5 0 0 1 7 7l-3 3",
  scan: "M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M2 12h20M8 8h8m-8 8h8",
  aim: "M12 2v5m0 10v5M2 12h5m10 0h5M12 4a8 8 0 1 1 0 16 8 8 0 1 1 0-16M12 11v2",
  play: "M6 3v18l15-9z", stop: "M5 5h14v14H5z",
  alert: "M8 2h8l6 6v8l-6 6H8l-6-6V8zM12 7v6m0 3.5v.5",
  logs: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5m4-1v5l3 2",
  robot: "M7 5h10v14H7zM3 7v10m18-10v10M10 9h4m-4 6h4",
  power: "M12 2v10M6 5a9 9 0 1 0 12 0",
  settings: "M3 6h4m4 0h10M3 18h10m4 0h4M7 4h4v4H7zm6 12h4v4h-4z",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  layers: "m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5",
  battery: "M2 6h17v12H2zM22 10v4M6 10v4m4-4v4m4-4v4",
  shield: "M12 2 3 6v6q1 7 9 10 8-3 9-10V6zM8 12l3 3 5-6",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  check: "m4 12 5 5L20 6",
  route: "M4 19V7a4 4 0 0 1 8 0v10a4 4 0 0 0 8 0V4m-3 3 3-3 3 3",
  cross: "M6 6l12 12M6 18 18 6",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill={name === "play" || name === "stop" ? "currentColor" : "none"}
    stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="ic">
    <path d={paths[name]} />
  </svg>;
}
