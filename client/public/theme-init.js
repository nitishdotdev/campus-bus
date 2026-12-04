/* global document */
// Apply the saved preference before the app or its styles render.
try {
  if (localStorage.getItem('campusbus-theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
  }
} catch {
  // The default palette is available without browser storage.
}
