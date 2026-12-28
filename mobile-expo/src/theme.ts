export interface ThemePalette {
  mode: 'light' | 'dark';
  bg: string;
  surface: string;
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  accent: string;
  accentSoft: string;
  accentInk: string;
  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
}

export const LIGHT_THEME: ThemePalette = {
  mode: 'light',
  bg: '#F4F6F3',
  surface: '#FFFFFF',
  surfaceMuted: '#EDF1EC',
  border: '#DDE3DB',
  borderStrong: '#C6D0C4',
  ink: '#141A17',
  inkMuted: '#4E5C54',
  inkSubtle: '#6E7C74',
  accent: '#0F766E',
  accentSoft: '#E2F3F0',
  accentInk: '#FFFFFF',
  ok: '#15803D',
  okSoft: '#DCFCE7',
  warn: '#B45309',
  warnSoft: '#FEF3C7',
  danger: '#B91C1C',
  dangerSoft: '#FEE2E2',
};

export const DARK_THEME: ThemePalette = {
  mode: 'dark',
  bg: '#0E1311',
  surface: '#161D1A',
  surfaceMuted: '#1E2723',
  border: '#27332D',
  borderStrong: '#36463E',
  ink: '#EFF4F1',
  inkMuted: '#A8B6AE',
  inkSubtle: '#829188',
  accent: '#2DD4BF',
  accentSoft: '#13322F',
  accentInk: '#091E1C',
  ok: '#4ADE80',
  okSoft: '#132C1D',
  warn: '#FBBF24',
  warnSoft: '#33270D',
  danger: '#F87171',
  dangerSoft: '#381818',
};
