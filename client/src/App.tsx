import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { createBrowserRouter, createMemoryRouter, createRoutesFromElements, Link, Navigate, Outlet, Route, RouterProvider, useLocation, useMatch, useSearchParams } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { isDemoPath, pauseProductionLiveForDemo } from './lib/api';
import { endLoadedDemoWorkspace } from './lib/demoLifecycle';
import { PlatformAuthProvider } from './lib/platformAuth';
import { SessionTimeoutDialog } from './components/platform/SessionTimeoutDialog';
import { RequireRole } from './components/RequireRole';
import { BrandedLoading, CampusBusLogo } from './components/brand/CampusBusLogo';
import { Landing } from './pages/Landing';
import { PublicLayout } from './components/public/PublicLayout';
import { CampaignAttribution } from './components/public/CampaignAttribution';
import { PublicMetadata } from './components/public/PublicMetadata';
import { About, CodeOfConduct, Contact, FrequentlyAskedQuestions, HowItWorks, Privacy, Terms } from './pages/PublicPages';
import { Features, ForColleges, ForDrivers, ForStudents, LiveBusTracking } from './pages/ProductPages';
import { ChooseRole } from './pages/ChooseRole';
import { PublicAuth } from './components/auth/AuthLayout';
import { SignIn } from './pages/SignIn';
import { SignUp } from './pages/SignUp';
import { AccountEmailLink, VerifyRecoveryEmail } from './pages/AccountEmailLink';
import { ChangePassword } from './pages/ChangePassword';
import { DemoLanding } from './pages/demo/DemoLanding';
import { usePath } from './lib/rolePath';

const PlatformLogin = lazy(() => import('./pages/platform/PlatformLogin').then((m) => ({ default: m.PlatformLogin })));
const DemoSession = lazy(() => import('./demo/DemoSession').then((m) => ({ default: m.DemoSession })));
const PlatformDashboard = lazy(() => import('./pages/platform/PlatformDashboard').then((m) => ({ default: m.PlatformDashboard })));
const BusChat = lazy(() => import('./pages/student/BusChat').then((m) => ({ default: m.BusChat })));
const ChatReports = lazy(() => import('./pages/admin/ChatReports').then((m) => ({ default: m.ChatReports })));
const StudentRoot = lazy(() => import('./components/student/StudentLayout').then((m) => ({ default: m.StudentRoot })));
const StudentDashboard = lazy(() => import('./pages/student/Dashboard').then((m) => ({ default: m.StudentDashboard })));
const AvailableBusesPage = lazy(() => import('./pages/student/AvailableBuses').then((m) => ({ default: m.AvailableBusesPage })));
const StudentRoutesPage = lazy(() => import('./pages/student/Routes').then((m) => ({ default: m.StudentRoutesPage })));
const StudentRouteDetailPage = lazy(() => import('./pages/student/Routes').then((m) => ({ default: m.StudentRouteDetailPage })));
const SchedulesPage = lazy(() => import('./pages/student/Schedules').then((m) => ({ default: m.SchedulesPage })));
const StudentAnnouncementsPage = lazy(() => import('./pages/student/Announcements').then((m) => ({ default: m.StudentAnnouncementsPage })));
const StudentSettingsPage = lazy(() => import('./pages/student/Settings').then((m) => ({ default: m.StudentSettingsPage })));
const DriverRoot = lazy(() => import('./components/driver/DriverLayout').then((m) => ({ default: m.DriverRoot })));
const DriverDashboard = lazy(() => import('./pages/driver/Dashboard').then((m) => ({ default: m.DriverDashboard })));
const DriverTripsPage = lazy(() => import('./pages/driver/Trips').then((m) => ({ default: m.DriverTripsPage })));
const DriverBusPage = lazy(() => import('./pages/driver/Bus').then((m) => ({ default: m.DriverBusPage })));
const DriverLiveLocationPage = lazy(() => import('./pages/driver/LiveLocation').then((m) => ({ default: m.DriverLiveLocationPage })));
const DriverAnnouncementsPage = lazy(() => import('./pages/driver/Announcements').then((m) => ({ default: m.DriverAnnouncementsPage })));
const DriverHistoryPage = lazy(() => import('./pages/driver/History').then((m) => ({ default: m.DriverHistoryPage })));
const DriverSettingsPage = lazy(() => import('./pages/driver/Settings').then((m) => ({ default: m.DriverSettingsPage })));
const AdminLayout = lazy(() => import('./components/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })));
const AdminOverview = lazy(() => import('./pages/admin/Overview').then((m) => ({ default: m.AdminOverview })));
const AdminBusesPage = lazy(() => import('./pages/admin/Buses').then((m) => ({ default: m.BusesPage })));
const AdminRoutesPage = lazy(() => import('./pages/admin/Routes').then((m) => ({ default: m.RoutesPage })));
const AdminDriversPage = lazy(() => import('./pages/admin/Drivers').then((m) => ({ default: m.DriversPage })));
const AdminTripsPage = lazy(() => import('./pages/admin/Trips').then((m) => ({ default: m.TripsPage })));
const AdminAnnouncementsPage = lazy(() => import('./pages/admin/Announcements').then((m) => ({ default: m.AnnouncementsPage })));
const AdminUsersPage = lazy(() => import('./pages/admin/Users').then((m) => ({ default: m.UsersPage })));
const AdminReportsPage = lazy(() => import('./pages/admin/Reports').then((m) => ({ default: m.ReportsPage })));
const AdminSettingsPage = lazy(() => import('./pages/admin/Settings').then((m) => ({ default: m.SettingsPage })));
const AdminAlertsPage = lazy(() => import('./pages/admin/Alerts').then((m) => ({ default: m.AlertsPage })));
const AdminActivityPage = lazy(() => import('./pages/admin/Activity').then((m) => ({ default: m.ActivityPage })));

// The Student pages are shared by the real dashboard (/student) and the public demo (/demo/student).
function studentPages() {
  return [
    <Route key="home" index element={<StudentDashboard />} />,
    <Route key="buses" path="buses" element={<AvailableBusesPage />} />,
    <Route key="chat" path="chat" element={<BusChat />} />,
    <Route key="routes" path="routes" element={<StudentRoutesPage />} />,
    <Route key="route" path="routes/:id" element={<StudentRouteDetailPage />} />,
    <Route key="schedules" path="schedules" element={<SchedulesPage />} />,
    <Route key="announcements" path="announcements" element={<StudentAnnouncementsPage />} />,
    <Route key="settings" path="settings" element={<StudentSettingsPage />} />
  ];
}

// The Driver pages are shared by the real dashboard (/driver) and the public demo (/demo/driver).
function driverPages() {
  return [
    <Route key="home" index element={<DriverDashboard />} />,
    <Route key="trips" path="trips" element={<DriverTripsPage />} />,
    <Route key="bus" path="bus" element={<DriverBusPage />} />,
    <Route key="live-location" path="live-location" element={<DriverLiveLocationPage />} />,
    <Route key="announcements" path="announcements" element={<DriverAnnouncementsPage />} />,
    <Route key="history" path="history" element={<DriverHistoryPage />} />,
    <Route key="settings" path="settings" element={<DriverSettingsPage />} />
  ];
}

// Keep workspace state between demo roles, not when leaving via a normal link or Back.
function DemoNavigationBoundary() {
  const demo = isDemoPath(useLocation().pathname);
  const previous = useRef(false);
  useLayoutEffect(() => {
    if (demo) pauseProductionLiveForDemo();
    else if (previous.current) endLoadedDemoWorkspace();
    previous.current = demo;
  }, [demo]);
  return null;
}

function AdminNotFound() {
  const path = usePath();
  return <section className="admin-page"><h1>Page not found</h1><p><Link to={path('/admin')}>Return to the dashboard</Link></p></section>;
}

function adminPages() {
  return [
    <Route key="home" index element={<AdminOverview />} />,
    <Route key="buses" path="buses" element={<AdminBusesPage />} />,
    <Route key="routes" path="routes" element={<AdminRoutesPage />} />,
    <Route key="drivers" path="drivers" element={<AdminDriversPage />} />,
    <Route key="trips" path="trips" element={<AdminTripsPage />} />,
    <Route key="assignments" path="assignments" element={<AdminTripsPage />} />,
    <Route key="announcements" path="announcements" element={<AdminAnnouncementsPage />} />,
    <Route key="users" path="users" element={<AdminUsersPage />} />,
    <Route key="students" path="students" element={<AdminUsersPage initialRole="student" />} />,
    <Route key="reports" path="reports" element={<AdminReportsPage />} />,
    <Route key="settings" path="settings" element={<AdminSettingsPage />} />,
    <Route key="alerts" path="alerts" element={<AdminAlertsPage />} />,
    <Route key="chat-reports" path="chat-reports" element={<ChatReports />} />,
    <Route key="activity" path="activity" element={<AdminActivityPage />} />,
    <Route key="not-found" path="*" element={<AdminNotFound />} />
  ];
}

function PlatformAuthRoutes() {
  const platformPath = useMatch('/super-admin/*');
  const [params] = useSearchParams();
  if (!platformPath && params.get('role') !== 'admin') return <Outlet />;
  return <PlatformAuthProvider><Outlet /></PlatformAuthProvider>;
}

const routes = createRoutesFromElements(
  <Route element={<AuthProvider>
    <DemoNavigationBoundary />
    <PublicMetadata />
    <CampaignAttribution />
    <Suspense fallback={<BrandedLoading />}>
      <Outlet />
    </Suspense>
  </AuthProvider>}>
    <Route element={<PublicLayout />}>
      <Route path="/" element={<Landing />} />
      <Route path="/how-it-works" element={<HowItWorks />} />
      <Route path="/about" element={<About />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/contact" element={<Contact />} />
      <Route path="/faq" element={<FrequentlyAskedQuestions />} />
      <Route path="/code-of-conduct" element={<CodeOfConduct />} />
      <Route path="/features" element={<Features />} />
      <Route path="/live-bus-tracking" element={<LiveBusTracking />} />
      <Route path="/for-students" element={<ForStudents />} />
      <Route path="/for-drivers" element={<ForDrivers />} />
      <Route path="/for-colleges" element={<ForColleges />} />
    </Route>
    <Route path="/choose-role" element={<PublicAuth><ChooseRole /></PublicAuth>} />
    <Route path="/signup" element={<PublicAuth><SignUp /></PublicAuth>} />
    <Route path="/account/password" element={<ChangePassword />} />
    <Route path="/account/email-link" element={<AccountEmailLink />} />
    <Route path="/account/recovery-email" element={<VerifyRecoveryEmail />} />
    <Route element={<PlatformAuthRoutes />}>
      <Route path="/signin" element={<PublicAuth><SignIn /></PublicAuth>} />
      <Route path="/super-admin" element={<><SessionTimeoutDialog /><Outlet /></>}>
        <Route index element={<Navigate to="/super-admin/dashboard" replace />} />
        <Route path="login" element={<PlatformLogin />} />
        <Route path="dashboard" element={<PlatformDashboard />} />
      </Route>
    </Route>
    <Route path="/student" element={<RequireRole role="student"><StudentRoot /></RequireRole>}>
      {studentPages()}
    </Route>
    <Route path="/demo" element={<DemoLanding />} />
    <Route path="/demo/student" element={<DemoSession role="student"><StudentRoot /></DemoSession>}>
      {studentPages()}
    </Route>
    <Route path="/demo/driver" element={<DemoSession role="driver"><DriverRoot /></DemoSession>}>
      {driverPages()}
    </Route>
    <Route path="/demo/admin" element={<DemoSession role="admin"><AdminLayout /></DemoSession>}>
      {adminPages()}
    </Route>
    <Route path="/driver" element={<RequireRole role="driver"><DriverRoot /></RequireRole>}>
      {driverPages()}
    </Route>
    <Route path="/admin" element={<RequireRole role="admin"><AdminLayout /></RequireRole>}>
      {adminPages()}
    </Route>
    <Route path="*" element={<main id="main" className="page"><CampusBusLogo size={64} alt="CampusBus" /><h1>Page not found</h1><p><a href="/">Go to the start page</a></p></main>} />
  </Route>
);

export function createAppRouter(initialPublicPath?: string) {
  return initialPublicPath === undefined
    ? createBrowserRouter(routes)
    : createMemoryRouter(routes, { initialEntries: [initialPublicPath] });
}

export function App({ router }: { router: ReturnType<typeof createAppRouter> }) {
  return <RouterProvider router={router} />;
}
