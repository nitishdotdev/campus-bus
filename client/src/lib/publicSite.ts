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
    description: 'Get answers about campus bus tracking, arrival estimates, transport updates and college onboarding.',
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
} as const;

export type PublicPath = keyof typeof publicPages;

export function publicPath(pathname: string): PublicPath | undefined {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (Object.hasOwn(publicPages, path)) return path as PublicPath;
}

export const publicNavigation = [
  { to: '/#features', label: 'Features' },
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
  ['What is CampusBus?', 'CampusBus is a campus transport management platform that connects students, drivers and administrators through GPS-based bus tracking, route information, announcements and emergency alerts.'],
  ['How do I track my campus bus?', 'Sign in to your student account, select your bus or route, and view its latest available location, next stop and estimated arrival time.'],
  ['Who can use CampusBus?', 'CampusBus is designed for students, bus drivers and campus administrators. Each role has a dedicated dashboard with relevant features and permissions.'],
  ['How accurate is the live bus location and ETA?', 'Location accuracy depends on GPS signal strength, internet connectivity and the driver’s device. Estimated arrival times may vary due to traffic and other conditions.'],
  ['How do I receive updates about bus delays or emergencies?', 'Check the announcements in your dashboard for updates published by authorized campus personnel, including announcements marked as alerts.'],
  ['Can my college use CampusBus?', 'CampusBus is designed for educational institutions looking to simplify bus tracking and fleet management. Contact the CampusBus team to discuss availability and onboarding.'],
  ['How can I report an issue or suggest a feature?', 'Use the contact or support information provided on the CampusBus website to report technical issues, submit feedback or request assistance.'],
] as const;
