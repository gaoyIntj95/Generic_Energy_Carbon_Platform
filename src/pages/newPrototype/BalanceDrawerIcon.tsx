const drawings = {
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-1.5 4.5L21 21',
  copy: 'M8 8h12v13H8zM16 8V3H3v13h5',
  assistant: 'M12 3c0 5-3 8-8 8 5 0 8 3 8 8 0-5 3-8 8-8-5 0-8-3-8-8ZM20 3v4m-2-2h4M5 16v5m-2-2h4',
  idea: 'M9 18v-2a6 6 0 1 1 6 0v2m-6 0h6m-5 3h4m-2-9v4m0-4-2-2m2 2 2-2',
  factory: 'M3 21V11l6-3v5l6-4v4h2l1-9h3l1 17H3Zm4-4h1m4 0h1m4 0h1',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  energy: 'M13 2 5 13h6l-1 9 9-12h-6l1-8Z',
  distribution: 'M12 6v5M5 17v-6h14v6M12 17v-6M10 2h4v4h-4zM3 17h4v4H3zM10 17h4v4h-4zM17 17h4v4h-4z',
  plug: 'M8 3v5m8-5v5M6 8h12v4c0 3-2.5 5-6 5s-6-2-6-5V8m6 9v5',
  trendUp: 'M6 18 18 6M8 6h10v10',
  trendDown: 'm6 6 12 12M8 18h10V8',
  leaf: 'M20 4C11 4 5 7 5 14a5 5 0 0 0 5 5c7 0 10-6 10-15ZM3 21l10-10',
  database: 'M4 7c0-2 3.6-4 8-4s8 2 8 4-3.6 4-8 4-8-2-8-4Zm0 0v10c0 2 3.6 4 8 4s8-2 8-4V7M4 12c0 2 3.6 4 8 4s8-2 8-4',
  shield: 'm12 3 8 3v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6l8-3Zm-4 9 3 3 5-5',
  alert: 'm12 3 10 18H2L12 3Zm0 7v4m0 3h.01',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6m0-10h.01',
  checkCircle: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM7 12l3 3 7-7',
  calendar: 'M4 6h16v15H4V6Zm4-3v6m8-6v6M4 11h16',
  chart: 'M3 21h18M5 17v-6h3v6m3 0V4h3v13m3 0V8h3v9',
  target: 'M20 12a8 8 0 1 1-8-8m4 8a4 4 0 1 1-4-4m0 4 8-8m-4 0h4v4',
  report: 'M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6',
  tasks: 'M8 5H5v16h14V5h-3M8 3h8v4H8Zm0 11 3 3 5-5',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  download: 'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
  chat: 'M4 5h16v12H9l-5 4V5Zm4 5h8m-8 3h5',
  attach: 'm8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9m-6 13 7-7',
  send: 'm3 10 18-7-7 18-3-8-8-3Zm8 3 10-10',
  cost: 'M21 6c0 2-4 4-9 4S3 8 3 6s4-4 9-4 9 2 9 4ZM3 6v12c0 2 4 4 9 4s9-2 9-4V6M3 12c0 2 4 4 9 4s9-2 9-4',
  fuel: 'M12 2c3 5-1 6 2 9 2-1 3-3 3-5 5 5 6 12 1 15-6 4-14 0-13-7 0-3 3-5 3-8 0 3 1 5 2 5 2-2 3-4 2-9Z',
};

export function BalanceDrawerIcon({ name }: { name: keyof typeof drawings }) {
  return <svg data-balance-drawer-icon="" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
    strokeLinecap="round" strokeLinejoin="round" focusable="false"><path d={drawings[name]} /></svg>;
}
