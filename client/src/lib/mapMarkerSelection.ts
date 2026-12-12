import L from 'leaflet';

interface BusMarkerChoice {
  id: number;
  label: string;
  marker: L.Marker;
}

export function enableBusMarkerKeys(marker: L.Marker, label: string, select: () => void): void {
  const element = marker.getElement();
  element?.setAttribute('aria-label', label);
  element?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    select();
  });
}

export function chooseBusMarker(map: L.Map, origin: BusMarkerChoice, choices: BusMarkerChoice[], select: (id: number) => void): void {
  const source = origin.marker.getElement();
  if (!source) return;
  const bounds = source.getBoundingClientRect();
  const overlapping = choices.filter(({ marker }) => {
    const other = marker.getElement()?.getBoundingClientRect();
    return other && bounds.left < other.right && bounds.right > other.left &&
      bounds.top < other.bottom && bounds.bottom > other.top;
  });
  if (overlapping.length <= 1) {
    select(origin.id);
    return;
  }

  const content = document.createElement('div');
  const title = document.createElement('h3');
  title.textContent = 'Choose a bus';
  const options = document.createElement('div');
  options.className = 'map-bus-options';
  content.append(title, options);
  const popup = L.popup({ className: 'map-bus-picker', maxWidth: 300 }).setLatLng(origin.marker.getLatLng()).setContent(content);
  popup.on('remove', () => {
    content.hidden = true;
  });
  for (const bus of overlapping.sort((a, b) => a.label.localeCompare(b.label))) {
    const button = document.createElement('button');
    button.type = 'button';
    const sharedLabel = overlapping.some((other) => other.id !== bus.id && other.label === bus.label);
    button.textContent = sharedLabel ? `${bus.label} · Bus ID ${bus.id}` : bus.label;
    button.addEventListener('click', () => {
      popup.remove();
      select(bus.id);
    });
    options.append(button);
  }
  content.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    popup.remove();
    source.focus({ preventScroll: true });
  });
  popup.openOn(map);
  options.querySelector('button')?.focus({ preventScroll: true });
}
