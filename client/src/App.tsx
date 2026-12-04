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

const StudentHome = lazy(() => import('./pages/Student').then((page) => ({ default: page.StudentHome })));
const RouteDetail = lazy(() => import('./pages/Student').then((page) => ({ default: page.RouteDetail })));
const StudentAnnouncements = lazy(() => import('./pages/Student').then((page) => ({ default: page.StudentAnnouncements })));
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
            <Route path="/student" element={<RequireRole role="student"><StudentHome /></RequireRole>} />
            <Route path="/student/routes/:id" element={<RequireRole role="student"><RouteDetail /></RequireRole>} />
            <Route path="/student/announcements" element={<RequireRole role="student"><StudentAnnouncements /></RequireRole>} />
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
