import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { RequireRole } from './components/RequireRole';
import { Landing } from './pages/Landing';
import { SignIn } from './pages/SignIn';
import { SignUp } from './pages/SignUp';
import { StudentHome, RouteDetail, StudentAnnouncements } from './pages/Student';
import { Driver } from './pages/Driver';
import { Admin } from './pages/Admin';
import { ChangePassword } from './pages/ChangePassword';

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/account/password" element={<ChangePassword />} />
          <Route path="/student" element={<RequireRole role="student"><StudentHome /></RequireRole>} />
          <Route path="/student/routes/:id" element={<RequireRole role="student"><RouteDetail /></RequireRole>} />
          <Route path="/student/announcements" element={<RequireRole role="student"><StudentAnnouncements /></RequireRole>} />
          <Route path="/driver" element={<RequireRole role="driver"><Driver /></RequireRole>} />
          <Route path="/admin" element={<RequireRole role="admin"><Admin /></RequireRole>} />
          <Route path="/admin/:section" element={<RequireRole role="admin"><Admin /></RequireRole>} />
          <Route path="*" element={<main id="main" className="page"><h1>Page not found</h1><p><a href="/">Go to the start page</a></p></main>} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
