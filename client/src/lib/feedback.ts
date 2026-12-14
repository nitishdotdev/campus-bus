import { ApiError, api } from './api';

export const feedbackLabels = { general: 'General feedback', bug: 'Bug report', feature: 'Feature request' };
export type FeedbackCategory = keyof typeof feedbackLabels;
export type FeedbackStatus = 'open' | 'resolved';
export type FeedbackFilter = FeedbackStatus | 'all';

interface FeedbackInput {
  category: FeedbackCategory;
  message: string;
  rating?: number;
}

export interface FeedbackItem extends Omit<FeedbackInput, 'rating'> {
  id: number;
  rating: number | null;
  status: FeedbackStatus;
  createdAt: string;
}

export interface FeedbackPage {
  items: FeedbackItem[];
  total: number;
  offset: number;
  limit: number;
}

export const feedbackApi = {
  submit: (body: FeedbackInput) => api<{ id: number }>('POST', '/api/feedback', body),
  withdraw: () => api<{ deleted: number }>('DELETE', '/api/feedback'),
  inbox: (status: FeedbackFilter, offset: number, signal: AbortSignal) => {
    const search = new URLSearchParams({ status, offset: String(offset), limit: '20' });
    return api<FeedbackPage>('GET', `/api/super-admin/feedback?${search}`, undefined, signal);
  },
  setStatus: (id: number, status: FeedbackStatus) =>
    api<{ id: number; status: FeedbackStatus }>('PATCH', `/api/super-admin/feedback/${id}`, { status }),
};

export function feedbackError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'NETWORK' || error.code === 'TIMEOUT' || error.status === 429 || error.status === 401) return error.message;
  }
  return fallback;
}
