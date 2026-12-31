import type { PhoneConfig } from './config';

/**
 * vici-wind keeps its dark mode and accent colour in these localStorage keys, and
 * marks same-origin frames with these classes when the agent flips the switch.
 * Using the same names is all it takes for the phone to follow the agent screen.
 */
export function applyTheme(theme: PhoneConfig['theme']): void {
  const root = document.documentElement;
  let mode: string | null = null;
  let accent: string | null = null;
  try {
    mode = localStorage.getItem('agc_theme');
    accent = localStorage.getItem('agc_accent');
  } catch {
    // Storage can be blocked in a frame from another site.
  }
  const wantsDark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('agc-dark', mode ? mode === 'dark' : wantsDark);
  if (accent && /^[0-9a-f]{6}$/.test(accent)) {
    root.classList.add('agc-accent');
    root.style.setProperty('--agc-accent', `#${accent}`);
  }
}
