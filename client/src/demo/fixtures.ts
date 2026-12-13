// Synthetic dataset for the public demo. "CampusBus Demo University" is fictional: the names, people,
// contact details and coordinates below are invented and do not describe a real institution, vehicle or route.
// Coordinates are fixed points on a made-up campus grid so the simulated buses stay on a plausible loop.

export const DEMO_CAMPUS = {
  name: 'CampusBus Demo University',
  transportEmail: 'transport.demo@example.com'
} as const;

export interface DemoStopFixture {
  id: number;
  name: string;
  lat: number;
  lng: number;
}

export interface DemoRouteFixture {
  id: number;
  code: string;
  name: string;
  stops: DemoStopFixture[];
  schedules: { id: number; departureTime: string; direction: string; days: number[] }[];
}

export interface DemoBusFixture {
  id: number;
  code: string;
  capacity: number;
  registrationNumber: string;
  driverName: string;
  routeId: number;
  /** Buses with an active trip at demo start. Scheduled buses have no trip and no position. */
  tripActive: boolean;
  baseSpeedMps: number;
}

const WEEKDAYS = [1, 2, 3, 4, 5];

function stops(list: [string, number, number][], firstId: number): DemoStopFixture[] {
  return list.map(([name, lat, lng], index) => ({ id: firstId + index, name, lat, lng }));
}

export const DEMO_ROUTES: DemoRouteFixture[] = [
  {
    id: 1, code: 'HST', name: 'Hostel Loop',
    stops: stops([
      ['Hostel Block A', 12.9530, 77.5985], ['Hostel Block B', 12.9548, 77.6010], ['Canteen Court', 12.9552, 77.6042],
      ['Sports Complex', 12.9535, 77.6062], ['Main Gate', 12.9510, 77.6050], ['Admin Block', 12.9500, 77.6015]
    ], 1),
    schedules: [
      { id: 1, departureTime: '08:00', direction: 'Outbound', days: WEEKDAYS },
      { id: 2, departureTime: '17:30', direction: 'Inbound', days: WEEKDAYS }
    ]
  },
  {
    id: 2, code: 'LIB', name: 'Library Express',
    stops: stops([
      ['Admin Block', 12.9500, 77.6015], ['Central Library', 12.9488, 77.6000], ['Science Park', 12.9470, 77.5978],
      ['Medical Centre', 12.9455, 77.5995], ['Research Annex', 12.9462, 77.6030], ['Main Gate', 12.9510, 77.6050]
    ], 7),
    schedules: [
      { id: 3, departureTime: '08:15', direction: 'Outbound', days: WEEKDAYS },
      { id: 4, departureTime: '18:00', direction: 'Inbound', days: WEEKDAYS }
    ]
  },
  {
    id: 3, code: 'ENG', name: 'Engineering Shuttle',
    stops: stops([
      ['Main Gate', 12.9510, 77.6050], ['Engineering Block', 12.9528, 77.6088], ['Innovation Hub', 12.9548, 77.6105],
      ['Workshop Yard', 12.9567, 77.6080], ['Hostel Block B', 12.9548, 77.6010], ['Canteen Court', 12.9552, 77.6042]
    ], 13),
    schedules: [
      { id: 5, departureTime: '07:45', direction: 'Outbound', days: WEEKDAYS },
      { id: 6, departureTime: '16:45', direction: 'Inbound', days: WEEKDAYS }
    ]
  },
  {
    id: 4, code: 'GATE', name: 'City Gate Line',
    stops: stops([
      ['Campus East Gate', 12.9488, 77.6100], ['Bus Bay', 12.9472, 77.6128], ['Guest House', 12.9455, 77.6090],
      ['Faculty Quarters', 12.9440, 77.6060], ['Visitor Parking', 12.9432, 77.6025], ['Admin Block', 12.9500, 77.6015]
    ], 19),
    schedules: [
      { id: 7, departureTime: '09:00', direction: 'Outbound', days: WEEKDAYS },
      { id: 8, departureTime: '19:00', direction: 'Inbound', days: WEEKDAYS }
    ]
  }
];

// Eight buses across four routes. Buses 1 to 4 each run one trip; buses 5 to 8 are scheduled only.
export const DEMO_BUSES: DemoBusFixture[] = [
  { id: 1, code: 'CB-01', capacity: 40, registrationNumber: 'DEMO-0001', driverName: 'Driver A (demo)', routeId: 1, tripActive: true, baseSpeedMps: 7.2 },
  { id: 2, code: 'CB-02', capacity: 40, registrationNumber: 'DEMO-0002', driverName: 'Driver B (demo)', routeId: 2, tripActive: true, baseSpeedMps: 6.8 },
  { id: 3, code: 'CB-03', capacity: 36, registrationNumber: 'DEMO-0003', driverName: 'Driver C (demo)', routeId: 3, tripActive: true, baseSpeedMps: 7.6 },
  { id: 4, code: 'CB-04', capacity: 36, registrationNumber: 'DEMO-0004', driverName: 'Driver D (demo)', routeId: 4, tripActive: true, baseSpeedMps: 6.4 },
  { id: 5, code: 'CB-05', capacity: 40, registrationNumber: 'DEMO-0005', driverName: 'Driver E (demo)', routeId: 1, tripActive: false, baseSpeedMps: 7.0 },
  { id: 6, code: 'CB-06', capacity: 40, registrationNumber: 'DEMO-0006', driverName: 'Driver F (demo)', routeId: 2, tripActive: false, baseSpeedMps: 6.9 },
  { id: 7, code: 'CB-07', capacity: 36, registrationNumber: 'DEMO-0007', driverName: 'Driver G (demo)', routeId: 3, tripActive: false, baseSpeedMps: 7.4 },
  { id: 8, code: 'CB-08', capacity: 36, registrationNumber: 'DEMO-0008', driverName: 'Driver H (demo)', routeId: 4, tripActive: false, baseSpeedMps: 6.6 }
];

/** Trip id for a bus that runs a demo trip. Trip ids are fixed so chat and notification links stay stable. */
export function demoTripId(busId: number): number {
  return 100 + busId;
}

export const DEMO_ANNOUNCEMENTS: { id: number; title: string; body: string; severity: 'info' | 'alert'; ageMinutes: number }[] = [
  { id: 1, title: 'Hostel Loop runs on a reduced timetable', body: 'Simulated notice: the 17:30 inbound departure leaves five minutes later this week.', severity: 'alert', ageMinutes: 90 },
  { id: 2, title: 'New bus stop at Innovation Hub', body: 'Simulated notice: Engineering Shuttle now serves the Innovation Hub stop on weekdays.', severity: 'info', ageMinutes: 60 * 26 },
  { id: 3, title: 'Transport office hours', body: 'Simulated notice: the transport desk is open 09:00 to 17:00 on weekdays.', severity: 'info', ageMinutes: 60 * 50 }
];

export const DEMO_CHAT_SEED: { tripId: number; senderName: string; role: 'driver' | 'student'; body: string; ageMinutes: number }[] = [
  { tripId: 101, senderName: 'Driver A (demo)', role: 'driver', body: 'Simulated message: leaving Hostel Block A in two minutes.', ageMinutes: 6 },
  { tripId: 101, senderName: 'Demo Student', role: 'student', body: 'Simulated message: I will be at Canteen Court.', ageMinutes: 4 },
  { tripId: 102, senderName: 'Driver B (demo)', role: 'driver', body: 'Simulated message: running about three minutes behind schedule.', ageMinutes: 9 },
  { tripId: 103, senderName: 'Driver C (demo)', role: 'driver', body: 'Simulated message: Engineering Block is clear.', ageMinutes: 3 },
  { tripId: 104, senderName: 'Driver D (demo)', role: 'driver', body: 'Simulated message: boarding at Bus Bay as usual.', ageMinutes: 12 }
];

/** Simulated service notice for one morning run, so the schedule and notice views have data to show. */
export const DEMO_SERVICE_NOTICES: { id: number; routeId: number; routeName: string; scheduleId: number; status: 'delayed' | 'cancelled'; note: string }[] = [
  { id: 1, routeId: 2, routeName: 'Library Express', scheduleId: 3, status: 'delayed', note: 'Simulated notice: expect about five minutes of delay on the morning run.' }
];
