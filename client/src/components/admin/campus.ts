import { useOutletContext } from 'react-router-dom';
import type { useApiData } from '../../lib/useApiData';

export interface Campus {
  name: string;
  transportEmail: string | null;
  chatRetentionDays: number;
}

/** The profile, overview and settings use one copy of the confirmed college record. */
export function useAdminCampus() {
  return useOutletContext<ReturnType<typeof useApiData<{ campus: Campus }>>>();
}
