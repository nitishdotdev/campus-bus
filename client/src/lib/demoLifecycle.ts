// The application can end a loaded demo synchronously without importing its
// renderer, simulated database and geometry on the public landing route.
let cleanup: (() => void) | undefined;

export function registerDemoCleanup(end: () => void): void {
  cleanup = end;
}

export function endLoadedDemoWorkspace(): void {
  cleanup?.();
}
