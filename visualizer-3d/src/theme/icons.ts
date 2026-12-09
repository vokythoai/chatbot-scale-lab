import type { TopoNode } from '../model/topology';
import type { ThemeName } from './palette';

/** Official marks in `public/icons/` (origins in `public/icons/SOURCES.md`). */
const FILES = {
  'k8s-user': { light: 'k8s-user.svg' },
  'k8s-svc': { light: 'k8s-svc.svg' },
  'k8s-hpa': { light: 'k8s-hpa.svg' },
  'k8s-pod': { light: 'k8s-pod.svg' },
  kubernetes: { light: 'kubernetes.svg' },
  keda: { light: 'keda.svg' },
  prometheus: { light: 'prometheus.svg' },
  redis: { light: 'redis.svg' },
  go: { light: 'go.svg' },
  postgresql: { light: 'postgresql.svg' },
  vllm: { light: 'vllm.svg' },
  // The Floci mark is near-black ink; on the dark ground it uses the logo's own white ink.
  floci: { light: 'floci-mark.svg', dark: 'floci-mark-dark.svg' },
} as const satisfies Record<string, { light: string; dark?: string }>;

export type IconName = keyof typeof FILES;

const BY_NODE: Readonly<Record<string, IconName>> = {
  users: 'k8s-user',
  'svc-entry': 'k8s-svc',
  'chatbot-api': 'go',
  'ws-gateway': 'go',
  'rag-worker': 'go',
  'mock-vllm': 'vllm',
  redis: 'redis',
  'redis-stream': 'redis',
  'redis-pubsub': 'redis',
  'redis-kv': 'redis',
  prometheus: 'prometheus',
  postgres: 'postgresql',
  floci: 'floci',
  interceptor: 'keda',
  'http-scaler': 'keda',
  'keda-operator': 'keda',
  'redis-scaler': 'keda',
  'prom-scaler': 'keda',
  hpa: 'k8s-hpa',
  'metrics-server': 'kubernetes',
  'pause-pods': 'k8s-pod',
};

export function iconFor(node: TopoNode): IconName {
  const icon = BY_NODE[node.id];
  if (!icon) throw new Error(`No icon mapped for component "${node.id}"`);
  return icon;
}

function fileOf(name: IconName, theme: ThemeName): string {
  const f: { light: string; dark?: string } = FILES[name];
  return theme === 'dark' && f.dark ? f.dark : f.light;
}

export function iconUrl(name: IconName, theme: ThemeName): string {
  return `icons/${fileOf(name, theme)}`;
}

const images = new Map<string, HTMLImageElement>();

/** Load and decode every icon variant once, before the first label is drawn. */
export async function loadIcons(): Promise<void> {
  const files = new Set<string>();
  for (const f of Object.values(FILES) as Array<{ light: string; dark?: string }>) {
    files.add(f.light);
    if (f.dark) files.add(f.dark);
  }
  await Promise.all(
    [...files].map(async (file) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = `icons/${file}`;
      await img.decode();
      images.set(file, img);
    }),
  );
}

/** The decoded image for a component's icon in `theme`; requires `loadIcons()` first. */
export function iconImage(node: TopoNode, theme: ThemeName): HTMLImageElement {
  const file = fileOf(iconFor(node), theme);
  const img = images.get(file);
  if (!img) throw new Error(`Icon ${file} drawn before loadIcons() finished`);
  return img;
}
