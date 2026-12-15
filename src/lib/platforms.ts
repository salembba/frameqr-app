export type PlatformId = 'facebook' | 'instagram' | 'x' | 'youtube';

export interface PlatformLayer {
  kind: 'path' | 'rect' | 'circle';
  d?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rx?: number;
  cx?: number;
  cy?: number;
  r?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

export interface PlatformSpec {
  id: PlatformId;
  label: string;
  defaultUrl: string;
  hosts: readonly string[];
  /** Original brand background shape & colors in a 24x24 viewBox */
  bgShape: {
    kind: 'circle' | 'rect';
    cx?: number;
    cy?: number;
    r?: number;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    rx?: number;
    fill?: string;
    gradientStops?: readonly { offset: string; color: string }[];
    /** Subtle border needed when dark-black X badge sits on dark UI surfaces */
    uiBorder?: string;
  };
  layers: readonly PlatformLayer[];
}

export const PLATFORMS: readonly PlatformSpec[] = [
  {
    id: 'facebook',
    label: 'Facebook',
    defaultUrl: 'https://www.facebook.com/',
    hosts: ['facebook.com', 'fb.com', 'fb.me'],
    bgShape: {
      kind: 'circle',
      cx: 12,
      cy: 12,
      r: 11,
      fill: '#1877F2',
    },
    layers: [
      {
        kind: 'path',
        d: 'M15.8 13.1l.48-3.15h-3.02V7.9c0-.86.42-1.7 1.78-1.7h1.38V3.52s-1.25-.21-2.45-.21c-2.5 0-4.13 1.51-4.13 4.25v2.39H7.07v3.15h2.77v7.63c.56.09 1.13.13 1.71.13s1.15-.04 1.71-.13V13.1h2.54z',
        fill: '#ffffff',
      },
    ],
  },
  {
    id: 'instagram',
    label: 'Instagram',
    defaultUrl: 'https://www.instagram.com/',
    hosts: ['instagram.com', 'instagr.am'],
    bgShape: {
      kind: 'rect',
      x: 1,
      y: 1,
      width: 22,
      height: 22,
      rx: 6,
      gradientStops: [
        { offset: '0%', color: '#F58529' },
        { offset: '35%', color: '#DD2A7B' },
        { offset: '70%', color: '#8134AF' },
        { offset: '100%', color: '#515BD4' },
      ],
    },
    layers: [
      {
        kind: 'rect',
        x: 5.2,
        y: 5.2,
        width: 13.6,
        height: 13.6,
        rx: 3.9,
        stroke: '#ffffff',
        strokeWidth: 1.85,
      },
      {
        kind: 'circle',
        cx: 12,
        cy: 12,
        r: 3.2,
        stroke: '#ffffff',
        strokeWidth: 1.85,
      },
      {
        kind: 'circle',
        cx: 16.05,
        cy: 7.95,
        r: 1.05,
        fill: '#ffffff',
      },
    ],
  },
  {
    id: 'x',
    label: 'X',
    defaultUrl: 'https://x.com/',
    hosts: ['x.com', 'twitter.com'],
    bgShape: {
      kind: 'rect',
      x: 1,
      y: 1,
      width: 22,
      height: 22,
      rx: 5.5,
      fill: '#000000',
      uiBorder: '#2d3f36',
    },
    layers: [
      {
        kind: 'path',
        d: 'M16.9 5.5h2.3l-5.02 5.74L20.1 19h-4.63l-3.63-4.74L7.7 19H5.4l5.37-6.14L5.1 5.5h4.75l3.28 4.33L16.9 5.5zm-.81 12.13h1.28L9.14 6.79H7.77l8.32 10.84z',
        fill: '#ffffff',
      },
    ],
  },
  {
    id: 'youtube',
    label: 'YouTube',
    defaultUrl: 'https://www.youtube.com/',
    hosts: ['youtube.com', 'youtu.be'],
    bgShape: {
      kind: 'rect',
      x: 1,
      y: 4,
      width: 22,
      height: 16,
      rx: 4.5,
      fill: '#FF0000',
    },
    layers: [
      {
        kind: 'path',
        d: 'M9.8 8.75L15.8 12l-6 3.25V8.75z',
        fill: '#ffffff',
      },
    ],
  },
];

export function getPlatformSpec(id: string): PlatformSpec | undefined {
  return PLATFORMS.find((p) => p.id === id);
}

export function detectPlatformFromUrl(url: string | null): PlatformId | null {
  if (!url) return null;
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    for (const platform of PLATFORMS) {
      if (platform.hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`))) {
        return platform.id;
      }
    }
  } catch {
    return null;
  }
  return null;
}
