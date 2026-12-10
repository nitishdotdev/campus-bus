import type L from 'leaflet';

/**
 * Keeps a mouse press on a bus marker from moving focus to the focusable map container.
 *
 * Leaflet makes the map container focusable. When a press focuses it, a browser can scroll the page to reveal the
 * whole map between mouse-down and mouse-up. The marker then moves away from the pointer, the release lands on the
 * map, and the map's click handler clears the selection. This cancels the default focus change and stops the press
 * before the map container sees it. Clicks, keyboard use and the marker's own DOM are unchanged.
 *
 * The listener is native and is attached to the marker's element each time the marker is added, and detached when it
 * is removed. A marker that is added again never gets a second listener, and a removed marker keeps none.
 * Map dragging that starts directly on a bus marker does not pan the map; ordinary dragging elsewhere is unaffected.
 */
export function keepPressOffMap(marker: L.Marker): void {
  let attached: HTMLElement | null = null;
  const press = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  const detach = (): void => {
    attached?.removeEventListener('mousedown', press);
    attached = null;
  };
  marker.on('add', () => {
    const element = marker.getElement();
    detach();
    if (!element) return;
    element.addEventListener('mousedown', press);
    attached = element;
  });
  marker.on('remove', detach);
}
