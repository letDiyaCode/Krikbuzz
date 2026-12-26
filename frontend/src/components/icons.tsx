const paths = {
  chat: "M4 3h16v14H9l-5 4zM8 8h8m-8 4h5",
  ask: "m10 3 2.5 6.5L19 12l-6.5 2.5L10 21l-2.5-6.5L1 12l6.5-2.5zM19 2v6m-3-3h6",
  mic: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4m-4 0h8",
  speaker: "M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14",
  send: "M3 3l18 9-18 9 3-9zM6 12h15",
  target: "M20 12a8 8 0 1 1-8-8m4 8a4 4 0 1 1-4-4m0 4 9-9m-4 1v3h3",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  live: "M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  trophy: "M6 3h12v5a6 6 0 0 1-12 0zM6 5H2q0 6 5 6m11-6h4q0 6-5 6m-5 3v6m-5 1h10",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  moon: "M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z",
  install: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  down: "M12 4v16m-7-7 7 7 7-7",
  eye: "M2 12Q12 -4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  palette: "M3 4h7v13a3.5 3.5 0 0 1-7 0zM10 9l5-5 5 5-11 11M16 14h5v7H7m-.5-4h.1",
  controls: "M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  check: "m4 12 5 5 11-11",
  reset: "M3 4v6h6M3 10a9 9 0 1 1 2 8",
  alert: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 7v6m0 4h.01",
  inbox: "M3 13l4-9h10l4 9v7H3zM3 13h5l2 3h4l2-3h5",
  layers: "m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  type: "M4 7V4h16v3M12 4v16m-4 0h8",
};
export type IconName = keyof typeof paths;

export function Icon({ name, size = 19 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
