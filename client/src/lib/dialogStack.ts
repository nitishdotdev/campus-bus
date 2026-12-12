// A single stack of open modal dialogs. Only the topmost dialog handles Escape and Tab, every dialog below it
// is made inert (no pointer, keyboard or assistive-technology interaction), and focus returns to the control
// that opened the dialog that is closing, or to the last control focused in the dialog now on top.

export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogEntry {
  backdrop: HTMLElement;
  panel: HTMLElement;
  opener: HTMLElement | null;
  /** The last control inside this dialog that had focus. Kept even if that control is later disabled. */
  lastFocused: HTMLElement | null;
  close: () => void;
}

const stack: DialogEntry[] = [];
let savedOverflow: string | null = null;
let listening = false;

function top(): DialogEntry | undefined {
  return stack[stack.length - 1];
}

function focusables(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[inert]'));
}

/** Focusing a disabled or hidden control, or body after a disabled opener blurs, can be a no-op. */
function tryFocus(element: HTMLElement | null): boolean {
  if (!element?.isConnected || element.closest('[inert]') || element.matches(':disabled')) return false;
  element.focus();
  return document.activeElement === element;
}

function onKeyDown(e: KeyboardEvent) {
  const current = top();
  if (!current) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    current.close();
    return;
  }
  if (e.key !== 'Tab') return;
  const items = focusables(current.panel);
  if (items.length === 0) {
    e.preventDefault();
    current.panel.focus();
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active && current.panel.contains(active);
  if (!inside) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function setInert(entry: DialogEntry, inert: boolean) {
  if (inert) entry.backdrop.setAttribute('inert', '');
  else entry.backdrop.removeAttribute('inert');
}

/** Registers a dialog as the new top of the stack and returns the function that removes it. */
export function pushDialog(entry: Omit<DialogEntry, 'opener' | 'lastFocused'>): () => void {
  const opener = document.activeElement as HTMLElement | null;
  const previous = top();
  if (previous) setInert(previous, true);
  const record: DialogEntry = { ...entry, opener, lastFocused: null };
  const onFocusIn = (e: FocusEvent) => {
    if (e.target instanceof HTMLElement) record.lastFocused = e.target;
  };
  record.panel.addEventListener('focusin', onFocusIn);
  if (stack.length === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  stack.push(record);
  if (!listening) {
    document.addEventListener('keydown', onKeyDown);
    listening = true;
  }
  const first = focusables(record.panel)[0];
  (first ?? record.panel).focus();

  return () => {
    record.panel.removeEventListener('focusin', onFocusIn);
    const index = stack.indexOf(record);
    if (index === -1) return;
    const wasTop = index === stack.length - 1;
    stack.splice(index, 1);
    if (stack.length === 0) {
      document.removeEventListener('keydown', onKeyDown);
      listening = false;
      document.body.style.overflow = savedOverflow ?? '';
      savedOverflow = null;
    }
    if (!wasTop) return;
    const next = top();
    if (next) setInert(next, false);
    const opener = record.opener;
    if (!next) {
      tryFocus(opener);
      return;
    }
    // Disabling the trigger during an async action can move focus to body before the nested dialog opens.
    // Do not restore focus outside the remaining modal even when that outside target is still mounted.
    if (opener && next.panel.contains(opener) && tryFocus(opener)) return;
    const last = next.lastFocused;
    if (last && next.panel.contains(last) && tryFocus(last)) return;
    if (!focusables(next.panel).some(tryFocus)) tryFocus(next.panel);
  };
}

/** Number of dialogs currently open. Exposed for tests and for components that must not act behind a dialog. */
export function openDialogCount(): number {
  return stack.length;
}
