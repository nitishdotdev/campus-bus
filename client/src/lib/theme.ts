export const THEME_KEY = 'campusbus-theme';

/** Sets the theme shared by every page, matching the ThemeToggle used on public pages. */
export function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // The theme stays active for this page session when storage is unavailable.
  }
}

export function currentTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
