import type { FleetBus, RouteDto, RouteStop } from '../../lib/studentData';
import { demoBusName } from '../../demo/fixtures';

type BusIdentity = Pick<FleetBus, 'busCode' | 'busId' | 'registrationNumber' | 'routeName'>;
type SearchRoute = Pick<RouteDto, 'code'> & { stops: Pick<RouteStop, 'name'>[] };

/** Dashboard shortcuts and the full fleet must agree about stop and service matches. */
export function matchesBus(bus: BusIdentity, route: SearchRoute | undefined, query: string, demo: boolean) {
  const q = query.trim().toLowerCase();
  return !q || [bus.busCode, demo ? demoBusName(bus.busId, bus.busCode) : '', bus.registrationNumber,
    bus.routeName, route?.code].some(value => value?.toLowerCase().includes(q))
    || Boolean(route?.stops.some(stop => stop.name.toLowerCase().includes(q)));
}
