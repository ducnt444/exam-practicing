import { useEffect, useState } from 'react';

// The page follows the system's light or dark setting until the user picks one, which is
// kept here. index.html applies the saved choice before the page draws, so it never flashes.
const KEY = 'theme';
const root = document.documentElement;
const systemDark = matchMedia('(prefers-color-scheme: dark)');

const current = () => root.dataset.theme ?? (systemDark.matches ? 'dark' : 'light');

/** The theme on screen, 'light' or 'dark', and a function to switch to the other one. */
export function useTheme() {
  const [theme, setTheme] = useState(current);

  // While no choice is saved, follow the system as it changes.
  useEffect(() => {
    const follow = () => setTheme(current());
    systemDark.addEventListener('change', follow);
    return () => systemDark.removeEventListener('change', follow);
  }, []);

  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch { /* private mode: the choice lasts this visit */ }
    setTheme(next);
  }

  return [theme, toggle];
}
