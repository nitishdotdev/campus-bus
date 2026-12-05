import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { RequireRole } from './components/RequireRole';
import { Landing } from './pages/Landing';
import { ChooseRole } from './pages/ChooseRole';
import { PublicAuth } from './components/auth/AuthLayout';
import { SignIn } from './pages/SignIn';
import { SignUp } from './pages/SignUp';
import { ChangePassword } from './pages/ChangePassword';

const StudentRoot = lazy(() => import('./components/student/StudentLayout').then((m) => ({ default: m.StudentRoot })));
const StudentDashboard = lazy(() => import('./pages/student/Dashboard').then((m) => ({ default: m.StudentDashboard })));
const AvailableBusesPage = lazy(() => import('./pages/student/AvailableBuses').then((m) => ({ default: m.AvailableBusesPage })));
const StudentRoutesPage = lazy(() => import('./pages/student/Routes').then((m) => ({ default: m.StudentRoutesPage })));
const StudentRouteDetailPage = lazy(() => import('./pages/student/Routes').then((m) => ({ default: m.StudentRouteDetailPage })));
const SchedulesPage = lazy(() => import('./pages/student/Schedules').then((m) => ({ default: m.SchedulesPage })));
const StudentAnnouncementsPage = lazy(() => import('./pages/student/Announcements').then((m) => ({ default: m.StudentAnnouncementsPage })));
const StudentSettingsPage = lazy(() => import('./pages/student/Settings').then((m) => ({ default: m.StudentSettingsPage })));
const Driver = lazy(() => import('./pages/Driver').then((page) => ({ default: page.Driver })));
const Admin = lazy(() => import('./pages/Admin').then((page) => ({ default: page.Admin })));

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<p className="page-loading" role="status">Loading…</p>}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/choose-role" element={<PublicAuth><ChooseRole /></PublicAuth>} />
            <Route path="/signin" element={<PublicAuth><SignIn /></PublicAuth>} />
            <Route path="/signup" element={<PublicAuth><SignUp /></PublicAuth>} />
            <Route path="/account/password" element={<ChangePassword />} />
            <Route path="/student" element={<RequireRole role="student"><StudentRoot /></RequireRole>}>
              <Route index element={<StudentDashboard />} />
              <Route path="buses" element={<AvailableBusesPage />} />
              <Route path="routes" element={<StudentRoutesPage />} />
              <Route path="routes/:id" element={<StudentRouteDetailPage />} />
              <Route path="schedules" element={<SchedulesPage />} />
              <Route path="announcements" element={<StudentAnnouncementsPage />} />
              <Route path="settings" element={<StudentSettingsPage />} />
            </Route>
            <Route path="/driver" element={<RequireRole role="driver"><Driver /></RequireRole>} />
            <Route path="/admin" element={<RequireRole role="admin"><Admin /></RequireRole>} />
            <Route path="/admin/:section" element={<RequireRole role="admin"><Admin /></RequireRole>} />
            <Route path="*" element={<main id="main" className="page"><h1>Page not found</h1><p><a href="/">Go to the start page</a></p></main>} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AuthProvider>
  );
}
