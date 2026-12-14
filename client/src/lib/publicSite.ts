export const PRODUCTION_ORIGIN = 'https://mycampusbus.vercel.app';

export const publicPages = {
  '/': {
    title: 'CampusBus — Real-Time Campus Bus Tracking',
    description: 'Track your campus buses, find routes and stops, check available ETAs, and read campus transport announcements.',
  },
  '/how-it-works': {
    title: 'How It Works | CampusBus',
    description: 'See how students track buses, drivers share GPS, and administrators manage campus transport with CampusBus.',
  },
  '/about': {
    title: 'About CampusBus',
    description: 'Learn why CampusBus was built, who it serves, and how it makes campus transport easier to follow and manage.',
  },
  '/faq': {
    title: 'Frequently Asked Questions | CampusBus',
    description: 'Get answers about college bus tracking, arrival estimates, the no-signup demo, student privacy and college onboarding.',
  },
  '/code-of-conduct': {
    title: 'Code of Conduct | CampusBus',
    description: 'Learn the rules for respectful trip chat, safe use of bus location data and reporting misconduct on CampusBus.',
  },
  '/privacy': {
    title: 'Privacy Policy | CampusBus',
    description: 'Learn how CampusBus uses account information, driver GPS data, cookies, and browser storage, and how to make a privacy request.',
  },
  '/terms': {
    title: 'Terms of Service | CampusBus',
    description: 'Read the terms for CampusBus accounts, authorized access, acceptable use, and limitations of tracking and ETAs.',
  },
  '/contact': {
    title: 'Contact & Support | CampusBus',
    description: 'Contact CampusBus for technical support, bug reports, feature suggestions, campus onboarding, and privacy inquiries.',
  },
  '/features': {
    title: 'Features | CampusBus',
    description: 'Explore CampusBus features: live bus positions, route and stop views, arrival estimates when data is recent, announcements, and college fleet management.',
  },
  '/live-bus-tracking': {
    title: 'Live Campus Bus Tracking | CampusBus',
    description: 'How CampusBus GPS bus tracking works, what the Live, Weak signal and Last known labels mean, and why arrival times are estimates.',
  },
  '/for-students': {
    title: 'Student Bus Tracking | CampusBus',
    description: 'Track your college bus on a live map, check routes and stops, see arrival estimates when they are available, and read transport announcements.',
  },
  '/for-drivers': {
    title: 'Driver Solutions | CampusBus',
    description: 'How campus bus drivers start assigned trips, share GPS location during service, and end trips in CampusBus.',
  },
  '/for-colleges': {
    title: 'College Transport Management | CampusBus',
    description: 'How colleges manage buses, drivers, routes, schedules and announcements in CampusBus, with each college’s transport data kept separate.',
  },
} as const;

export type PublicPath = keyof typeof publicPages;

/** One description of the product, reused by structured data and llms.txt so every surface says the same thing. */
export const productDescription = 'CampusBus is a multi-college bus tracking and transport management web app for students, drivers and college transport teams.';

export function publicPath(pathname: string): PublicPath | undefined {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (Object.hasOwn(publicPages, path)) return path as PublicPath;
}

export const publicNavigation = [
  { to: '/features', label: 'Features' },
  { to: '/how-it-works', label: 'How It Works' },
  { to: '/about', label: 'About' },
] as const;

export const footerNavigation = [
  { to: '/faq', label: 'FAQ' },
  { to: '/code-of-conduct', label: 'Code of Conduct' },
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/contact', label: 'Contact' },
] as const;

export const supportEmail = 'nikusi099@gmail.com';

// The public StudyKarle Contact page uses these same developer profiles.
export const socialLinks = {
  github: { label: 'GitHub', href: 'https://github.com/nitishdotdev' },
  linkedin: { label: 'LinkedIn', href: 'https://www.linkedin.com/in/nitishdotdev' },
  instagram: { label: 'Instagram', href: 'https://www.instagram.com/nitishdotdev' },
} as const;

export const externalRel = 'noopener noreferrer';

export const campusRoles = [
  {
    role: 'student', name: 'Students', color: 'blue',
    description: 'Choose a route, track buses, and check the next stop and ETA when available.',
    steps: ['Create or sign in to a student account.', 'Open live tracking and select an available route and bus.', 'Check the latest position, next stop and ETA when they are available.', 'Read announcements, including updates marked as alerts.'],
  },
  {
    role: 'driver', name: 'Drivers', color: 'pink',
    description: 'Run assigned trips, share the bus location, and report incidents to the transport office.',
    steps: ['Sign in with the driver account provided by your transport office.', 'Review your bus and route assignment and start the trip.', 'Allow location access and share GPS from the driver dashboard.', 'End the trip when service finishes.'],
  },
  {
    role: 'admin', name: 'Administrators', color: 'green',
    description: 'Manage routes, buses and assignments, monitor the fleet, and publish service updates.',
    steps: ['Sign in with an authorized administrator account.', 'Manage buses, routes, drivers and assignments.', 'Monitor active trips and available fleet locations.', 'Review driver incident reports and publish announcements or alerts.'],
  },
] as const;

export const faqs = [
  ['What is CampusBus?', productDescription + ' It shows available bus locations, routes, stops and estimated arrival times, and lets college transport teams manage service updates.'],
  ['How do I track my campus bus?', 'Sign in to your student account, select your bus or route, and view its latest available location, next stop and estimated arrival time.'],
  ['Who can use CampusBus?', 'Students, drivers and college administrators have separate campus dashboards. Platform administrators onboard and manage colleges through a separate dashboard.'],
  ['How accurate is the live bus location and ETA?', 'Location accuracy depends on GPS signal strength, internet connectivity and the driver’s device. Estimated arrival times may vary due to traffic and other conditions.'],
  ['How do I receive updates about bus delays or emergencies?', 'Check the announcements in your dashboard for updates published by authorized campus personnel, including announcements marked as alerts.'],
  ['Can my college use CampusBus?', 'CampusBus is designed for educational institutions looking to simplify bus tracking and fleet management. Contact the CampusBus team to discuss availability and onboarding.'],
  ['How can I report an issue or suggest a feature?', 'Use the contact or support information provided on the CampusBus website to report technical issues, submit feedback or request assistance.'],
  ['How does CampusBus work?', 'A driver shares GPS location during an assigned trip. CampusBus checks each update on the server, keeps the latest accepted position for each bus, and shows that position on the live map to signed-in students and administrators.'],
  ['How does live GPS tracking work?', 'A bus position is labelled Live when its last accepted update is recent and accurate. By default, an update within 15 seconds is Live. An update that is older or less accurate is labelled Weak signal, and an update older than 60 seconds is labelled Last known. If no accepted position exists, CampusBus shows no position rather than guessing one.'],
  ['How do drivers share their location?', 'A driver signs in with the account provided by the transport office, starts the assigned trip, and allows location access on the device. The driver dashboard sends location updates while the trip is active, and the driver ends the trip when service finishes.'],
  ['How are estimated arrival times calculated?', 'CampusBus estimates arrival from recent accepted bus movement and the distance to upcoming stops in route order. When reliable data is missing, an estimate may be unavailable. Estimates are approximate and do not include live traffic.'],
  ['How do colleges manage buses and routes?', 'Administrators add buses, drivers, routes and stops, set schedules, assign drivers to buses and trips, monitor active trips, and publish announcements and alerts from the administrator dashboard.'],
  ['Can CampusBus support multiple colleges?', 'Yes. Each college has its own buses, routes, drivers, trips and announcements, and CampusBus keeps that transport data separate for each college. The CampusBus team sets up each college’s account.'],
  ['How does CampusBus protect student information?', 'Each account has a role, and the server checks that role on every request, so students cannot reach driver or administrator functions. Passwords are stored as hashes and sessions use secure tokens. Students do not share their own GPS location with CampusBus. The Privacy Policy describes what is collected and why.'],
  ['Can students access another college’s transport data?', 'No. Students and administrators see only the buses, routes and announcements for their own college, and the server refuses requests for another college’s records.'],
  ['What happens when a driver’s internet connection fails?', 'The driver app keeps the latest location update, retries sending it, and stops after repeated failures or when the update is too old to be useful. It then shows the driver an offline status. CampusBus does not store a backlog of old positions to send later. Students see the last accepted position with its status label until new updates arrive.'],
  ['What happens when GPS information becomes outdated?', 'CampusBus does not invent a position. The map labels an update that is older than the live window or less accurate as Weak signal, and an older update as Last known. Arrival estimates are withheld when the tracking data does not support a reliable forecast.'],
  ['How can a college register or request access?', 'Contact CampusBus through the Contact page to discuss onboarding. Administrator and driver accounts are not open to public signup; they are issued for each college.'],
  ['What if my college is not listed?', 'The list includes colleges that are accepting public student enrollment. If yours is not listed, ask your transport office for an invitation code or check whether it has onboarded.'],
  ['Why is my bus not showing live?', 'Your bus may not be on an active trip, or the driver’s phone may have lost GPS or connectivity. A last known position is not a live location.'],
  ['Can I try CampusBus without signing up?', 'Yes. The public demo lets you explore the student, driver and college administrator views without an account. Its buses, trips and arrival estimates are simulated. Live campus tracking requires an account for a participating college.'],
  ['How can I spend less time waiting for my college bus?', 'Before leaving for your stop, check the bus’s latest position, its freshness label and any available arrival estimate. If the location is last known or the ETA is missing, check a campus announcement or ask your transport office instead of relying on the map.'],
  ['Does CampusBus work on mobile devices?', 'CampusBus is built as a responsive web app for mobile browsers. Driver location sharing depends on the phone allowing location access, and GPS accuracy varies by device and signal strength.'],
] as const;
