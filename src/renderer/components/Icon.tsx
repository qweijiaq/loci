const paths = {
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  next: 'M9 5l7 7-7 7',
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  close: "M6 6l12 12M18 6 6 18",
  today: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  library: 'M4 4v16M8 4v16m4-15 4-1 5 15-4 1z',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  weekly: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4m8-4v4m-8 8h3',
  topics: 'M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0m14 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0M10.5 8l-4 7m7-7 4 7M8 18h8',
  thoughts: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4m-2-4v-6l-2-2m2 2 2-2',
  notes: 'M19 12v7q0 2-2 2H5q-2 0-2-2V7q0-2 2-2h7M9 15l1-4 9-9 3 3-9 9z',
  threads: 'M4 6a10 10 0 1 1-1 10M4 2v5h5m3 0v6l4 2',
  read: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  research: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6M7 10h6m-3-3v6',
  down: 'M6 9l6 6 6-6',
  check: 'M4 12l5 5 11-11',
  file: 'M6 3h8l5 5v13H5V3zM14 3v6h5M9 13h6m-6 4h4',
  desk: 'M3 4h7l2 3h9v13H3zM7 12h9M7 16h5',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z',
  paste: 'M9 5H5v16h14V5h-4M9 3h6v4H9zM9 12h6m-6 4h4',
}
export type IconName = keyof typeof paths

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
