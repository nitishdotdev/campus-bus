// Typed calls to the platform API. Every response is served no-store by the server; nothing here caches a result.
import { api } from './api';

export type CollegeStatus = 'active' | 'suspended' | 'archived';
export type LifecycleAction = 'suspend' | 'reactivate' | 'archive' | 'unarchive';

export interface PlatformUser {
  id: number;
  email: string;
  fullName: string;
  role: string;
}

export interface PlatformSession {
  user: PlatformUser;
  scope: 'platform' | 'college';
  csrfToken: string;
  platformAccess?: boolean;
}

export interface PlatformSignInResult {
  user: PlatformUser;
  scope: 'platform';
  csrfToken: string;
  /** Present only on first enrollment. Shown once, then never returned again. */
  recoveryCodes?: string[];
}

export interface EnrollmentDetails {
  manualKey: string;
  otpauthUri: string;
}

export interface MfaChallenge {
  purpose: 'enroll' | 'verify';
  challenge: string;
  expiresAt: string;
  enrollment?: EnrollmentDetails;
}

export interface CollegeItem {
  id: number;
  slug: string;
  name: string;
  status: CollegeStatus;
  statusReason: string | null;
  statusChangedAt: string;
  suspendedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  memberCount: number;
  busCount: number;
  activeTrips: number;
}

export interface CollegeList {
  items: CollegeItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface CollegeCounts {
  members: number;
  admins: number;
  drivers: number;
  students: number;
  buses: number;
  routes: number;
  activeTrips: number;
  openIncidents: number;
}

export interface HistoryItem {
  action: string;
  at: string;
  actorId: number | null;
  reason: string | null;
  from: unknown;
  to: unknown;
}

export interface CollegeDetail {
  college: CollegeItem;
  counts: CollegeCounts;
  history: HistoryItem[];
}

export interface LifecycleEffects {
  endedTrips: number;
  releasedAssignments: number;
  revokedSessions: number;
  openIncidents: number;
}

export interface LifecycleBody {
  action: LifecycleAction;
  reason?: string;
  endActiveTrips?: boolean;
  acknowledgeOpenIncidents?: boolean;
}

export interface Overview {
  counts: {
    students: number;
    drivers: number;
    college_admins: number;
    buses_total: number;
    buses_active: number;
    trips_live: number;
    trips_completed: number;
    trips_ended_administratively: number;
    incidents_open: number;
  };
  recentColleges: { id: number; slug: string; name: string; createdAt: string }[];
  recentActivity: { action: string; entity: string; collegeId: number | null; at: string }[];
}

/** Server-side deadlines for the platform session, returned after each user-driven activity report. */
export interface PlatformActivity {
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  idleTimeoutMs: number;
  absoluteLifetimeMs: number;
}

export const platformApi = {
  session: () => api<PlatformSession>('GET', '/api/auth/me'),
  activity: () => api<PlatformActivity>('POST', '/api/super-admin/activity'),
  password: (email: string, password: string, enrollmentToken?: string) =>
    api<{ mfa: MfaChallenge }>('POST', '/api/super-admin/login', {
      email,
      password,
      ...(enrollmentToken ? { enrollmentToken } : {})
    }),
  totp: (challenge: string, code: string) =>
    api<PlatformSignInResult>('POST', '/api/super-admin/login/mfa', { challenge, code }),
  recovery: (challenge: string, code: string) =>
    api<PlatformSignInResult>('POST', '/api/super-admin/login/recovery', { challenge, code }),
  logout: () => api<void>('POST', '/api/super-admin/logout', {}),
  switchToCollege: () => api<PlatformSignInResult>('POST', '/api/super-admin/switch-to-college', {}),
  reauth: (password: string, code: string) => api<void>('POST', '/api/super-admin/reauth', { password, code }),
  overview: () => api<Overview>('GET', '/api/super-admin/overview'),
  colleges: (params: { status?: CollegeStatus | ''; q?: string; limit?: number; offset?: number }) => {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.q) search.set('q', params.q);
    search.set('limit', String(params.limit ?? 20));
    search.set('offset', String(params.offset ?? 0));
    return api<CollegeList>('GET', `/api/super-admin/colleges?${search.toString()}`);
  },
  college: (id: number) => api<CollegeDetail>('GET', `/api/super-admin/colleges/${id}`),
  createCollege: (body: { slug: string; name: string }) =>
    api<{ college: CollegeItem }>('POST', '/api/super-admin/colleges', body),
  lifecycle: (id: number, body: LifecycleBody) =>
    api<CollegeDetail & { effects: LifecycleEffects }>('POST', `/api/super-admin/colleges/${id}/lifecycle`, body)
};
