import type { RegionKind, Role } from '../model/topology';

export type ThemeName = 'light' | 'dark';

export interface Palette {
  name: ThemeName;
  ground: string;
  grid: string;
  plate: Record<RegionKind, string>;
  plateSide: string;
  plateBorder: string;
  ink: string;
  muted: string;
  /** Block body faces: top, front (-Z), right (+X). */
  body: [string, string, string];
  role: Record<Role, string>;
  roleTint: Record<Role, string>;
  status: { saturated: string; failing: string };
  statusText: { saturated: string; failing: string };
  focus: string;
  edge: { data: string; control: string };
  dot: { request: string; response: string; signal: string };
  podPending: string;
  tickBusy: string;
  token: string;
  /** How far dimmed components fade toward the plate colour. */
  dim: number;
  css: Record<string, string>;
}

const LIGHT: Palette = {
  name: 'light',
  ground: '#f4f6f8',
  grid: '#e3e7ec',
  plate: { cluster: '#eceff3', control: '#e7eaef', namespace: '#f9fafb', pool: '#eff2f6' },
  plateSide: '#d5dbe2',
  plateBorder: '#b9c3ce',
  ink: '#17202b',
  muted: '#4b5866',
  body: ['#ffffff', '#e7ebef', '#d5dbe2'],
  role: {
    external: '#5b6878',
    ingress: '#2563eb',
    compute: '#475569',
    data: '#0f766e',
    model: '#b7860b',
    control: '#4b5563',
  },
  roleTint: {
    external: '#eef1f4',
    ingress: '#e3ecfd',
    compute: '#e9edf2',
    data: '#dcf1ee',
    model: '#f8efd2',
    control: '#eceef1',
  },
  status: { saturated: '#ea580c', failing: '#dc2626' },
  statusText: { saturated: '#c2410c', failing: '#b91c1c' },
  focus: '#2563eb',
  edge: { data: '#334155', control: '#6b7785' },
  dot: { request: '#1d4ed8', response: '#0f766e', signal: '#4b5563' },
  podPending: '#8b97a6',
  tickBusy: '#ffffff',
  token: '#6b7785',
  dim: 0.62,
  css: {
    '--bg': '#f4f6f8',
    '--surface': '#ffffff',
    '--surface-2': '#eef1f4',
    '--border': '#d3d9e0',
    '--border-strong': '#aab4bf',
    '--ink': '#17202b',
    '--muted': '#4b5866',
    '--focus': '#2563eb',
    '--accent': '#1d4ed8',
    '--accent-ink': '#ffffff',
    '--saturated': '#c2410c',
    '--failing': '#b91c1c',
    '--sim-bg': '#e9edf2',
    '--shadow': '0 1px 2px rgba(23, 32, 43, 0.06), 0 4px 12px rgba(23, 32, 43, 0.06)',
  },
};

const DARK: Palette = {
  name: 'dark',
  ground: '#0f141b',
  grid: '#18202a',
  plate: { cluster: '#131a22', control: '#161c24', namespace: '#18212b', pool: '#1c2632' },
  plateSide: '#0a0e13',
  plateBorder: '#334252',
  ink: '#e6edf3',
  muted: '#a6b3c0',
  body: ['#273342', '#1d2733', '#161e28'],
  role: {
    external: '#9aa8b8',
    ingress: '#60a5fa',
    compute: '#a7b4c4',
    data: '#2dd4bf',
    model: '#facc15',
    control: '#9aa6b4',
  },
  roleTint: {
    external: '#26303c',
    ingress: '#1f3557',
    compute: '#2a3542',
    data: '#173d3b',
    model: '#3d3516',
    control: '#262f3a',
  },
  status: { saturated: '#fb923c', failing: '#f87171' },
  statusText: { saturated: '#fdba74', failing: '#fca5a5' },
  focus: '#93c5fd',
  edge: { data: '#c3cedb', control: '#8392a3' },
  dot: { request: '#93c5fd', response: '#5eead4', signal: '#cbd5e1' },
  podPending: '#6b7a8c',
  tickBusy: '#0b1016',
  token: '#94a3b8',
  dim: 0.6,
  css: {
    '--bg': '#0f141b',
    '--surface': '#161d26',
    '--surface-2': '#1d2632',
    '--border': '#2c3846',
    '--border-strong': '#475668',
    '--ink': '#e6edf3',
    '--muted': '#a6b3c0',
    '--focus': '#93c5fd',
    '--accent': '#93c5fd',
    '--accent-ink': '#0b1016',
    '--saturated': '#fdba74',
    '--failing': '#fca5a5',
    '--sim-bg': '#1f2833',
    '--shadow': '0 1px 2px rgba(0, 0, 0, 0.3), 0 6px 16px rgba(0, 0, 0, 0.28)',
  },
};

export const PALETTES: Readonly<Record<ThemeName, Palette>> = { light: LIGHT, dark: DARK };

export function applyCssTheme(p: Palette): void {
  const root = document.documentElement;
  for (const [k, v] of Object.entries(p.css)) root.style.setProperty(k, v);
  for (const [k, v] of Object.entries(p.role)) root.style.setProperty(`--role-${k}`, v);
  root.style.setProperty('--status-saturated', p.status.saturated);
  root.style.setProperty('--status-failing', p.status.failing);
  root.style.setProperty('--edge-data', p.edge.data);
  root.style.setProperty('--edge-control', p.edge.control);
  root.style.setProperty('--dot-request', p.dot.request);
  root.style.setProperty('--dot-response', p.dot.response);
  root.style.setProperty('--dot-signal', p.dot.signal);
  root.style.setProperty('--pod-pending', p.podPending);
  root.dataset.theme = p.name;
  root.style.colorScheme = p.name;
}

/** Linear blend of two hex colours, t=0 → a, t=1 → b. */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t);
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}
