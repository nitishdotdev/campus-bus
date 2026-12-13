import { demoLandmarks } from './geography';

// The transit service, college, drivers, schedules and trips are fictional.
// Street-side waypoints near real metro stations come from the attributed demo map extract.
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
  displayName?: string;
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

function stops(indices: number[], firstId: number): DemoStopFixture[] {
  return indices.map((index, i) => ({ id: firstId + i, ...demoLandmarks[index]! }));
}

export const DEMO_ROUTES: DemoRouteFixture[] = [
  {
    id: 1, code: 'SNE', name: 'Shaheed Nagar – Arthala',
    stops: stops([0, 1, 2, 3, 4, 5], 1),
    schedules: [
      { id: 1, departureTime: '08:00', direction: 'Outbound', days: WEEKDAYS },
      { id: 2, departureTime: '17:30', direction: 'Inbound', days: WEEKDAYS }
    ]
  },
  {
    id: 2, code: 'RNE', name: 'Rajendra Nagar – Shaheed Sthal',
    stops: stops([2, 3, 4, 5, 6, 7], 7),
    schedules: [
      { id: 3, departureTime: '08:15', direction: 'Outbound', days: WEEKDAYS },
      { id: 4, departureTime: '18:00', direction: 'Inbound', days: WEEKDAYS }
    ]
  },
  {
    id: 3, code: 'SSW', name: 'Shaheed Sthal – Rajendra Nagar',
    stops: stops([7, 6, 5, 4, 3, 2], 13),
    schedules: [
      { id: 5, departureTime: '07:45', direction: 'Outbound', days: WEEKDAYS },
      { id: 6, departureTime: '16:45', direction: 'Inbound', days: WEEKDAYS }
    ]
  },
  {
    id: 4, code: 'ATW', name: 'Arthala – Shaheed Nagar',
    stops: stops([5, 4, 3, 2, 1, 0], 19),
    schedules: [
      { id: 7, departureTime: '09:00', direction: 'Outbound', days: WEEKDAYS },
      { id: 8, departureTime: '19:00', direction: 'Inbound', days: WEEKDAYS }
    ]
  }
];

// Eight buses across four routes. Buses 1 to 4 each run one trip; buses 5 to 8 are scheduled only.
export const DEMO_BUSES: DemoBusFixture[] = [
  { id: 1, code: 'CB-01', displayName: 'Campus Express', capacity: 40, registrationNumber: 'DEMO-0001', driverName: 'Rajesh Sharma', routeId: 1, tripActive: true, baseSpeedMps: 7.2 },
  { id: 2, code: 'CB-02', displayName: 'Metro Connector', capacity: 40, registrationNumber: 'DEMO-0002', driverName: 'Amit Verma', routeId: 2, tripActive: true, baseSpeedMps: 6.8 },
  { id: 3, code: 'CB-03', displayName: 'City Shuttle', capacity: 36, registrationNumber: 'DEMO-0003', driverName: 'Sandeep Kumar', routeId: 3, tripActive: true, baseSpeedMps: 7.6 },
  { id: 4, code: 'CB-04', displayName: 'Bluebird Shuttle', capacity: 36, registrationNumber: 'DEMO-0004', driverName: 'Manoj Singh', routeId: 4, tripActive: true, baseSpeedMps: 6.4 },
  { id: 5, code: 'CB-05', displayName: 'Sunrise Express', capacity: 40, registrationNumber: 'DEMO-0005', driverName: 'Ravi Gupta', routeId: 1, tripActive: false, baseSpeedMps: 7.0 },
  { id: 6, code: 'CB-06', displayName: 'Eastbound Link', capacity: 40, registrationNumber: 'DEMO-0006', driverName: 'Kavita Singh', routeId: 2, tripActive: false, baseSpeedMps: 6.9 },
  { id: 7, code: 'CB-07', displayName: 'Metro Rider', capacity: 36, registrationNumber: 'DEMO-0007', driverName: 'Anil Mehta', routeId: 3, tripActive: false, baseSpeedMps: 7.4 },
  { id: 8, code: 'CB-08', displayName: 'Westbound Link', capacity: 36, registrationNumber: 'DEMO-0008', driverName: 'Rakesh Yadav', routeId: 4, tripActive: false, baseSpeedMps: 6.6 }
];

/** Never reuse a fixture identity for a renamed or newly created vehicle. */
export const DEMO_VISITOR_DRIVER_NAME = 'Varun Kapoor';

export function demoBusName(busId: number, busCode: string): string | undefined {
  return DEMO_BUSES.find(bus => bus.id === busId && bus.code === busCode)?.displayName;
}

/** Trip id for a bus that runs a demo trip. Trip ids are fixed so chat and notification links stay stable. */
export function demoTripId(busId: number): number {
  return 100 + busId;
}

export const DEMO_ANNOUNCEMENTS: { id: number; title: string; body: string; severity: 'info' | 'alert'; ageMinutes: number }[] = [
  { id: 1, title: 'Campus Express evening departure', body: 'Simulated notice: the 17:30 inbound departure leaves five minutes later this week.', severity: 'alert', ageMinutes: 90 },
  { id: 2, title: 'Hindon River boarding', body: 'Simulated notice: City Shuttle boards near Hindon River Metro on weekdays.', severity: 'info', ageMinutes: 60 * 26 },
  { id: 3, title: 'Transport office hours', body: 'Simulated notice: the transport desk is open 09:00 to 17:00 on weekdays.', severity: 'info', ageMinutes: 60 * 50 }
];

export const DEMO_CHAT_SEED: { tripId: number; senderName: string; role: 'driver' | 'student'; body: string; ageMinutes: number }[] = [
  { tripId: 101, senderName: 'Rajesh Sharma', role: 'driver', body: 'Simulated message: leaving Shaheed Nagar Metro in two minutes.', ageMinutes: 6 },
  { tripId: 101, senderName: 'Demo Student', role: 'student', body: 'Simulated message: I will be at Shyam Park Metro.', ageMinutes: 4 },
  { tripId: 102, senderName: 'Amit Verma', role: 'driver', body: 'Simulated message: running about three minutes behind schedule.', ageMinutes: 9 },
  { tripId: 103, senderName: 'Sandeep Kumar', role: 'driver', body: 'Simulated message: Mohan Nagar Metro is clear.', ageMinutes: 3 },
  { tripId: 104, senderName: 'Manoj Singh', role: 'driver', body: 'Simulated message: boarding at Arthala Metro as usual.', ageMinutes: 12 }
];

/** Simulated service notice for one morning run, so the schedule and notice views have data to show. */
export const DEMO_SERVICE_NOTICES: { id: number; routeId: number; routeName: string; scheduleId: number; status: 'delayed' | 'cancelled'; note: string }[] = [
  { id: 1, routeId: 2, routeName: DEMO_ROUTES[1]!.name, scheduleId: 3, status: 'delayed', note: 'Simulated notice: expect about five minutes of delay on the morning run.' }
];
