import { haversineMeters, TELEMETRY_LIMITS } from '@campusbus/shared';
import type { Fix } from './gps';

interface Battery extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

type Device = Navigator & {
  getBattery?: () => Promise<Battery>;
  connection?: { saveData?: boolean; effectiveType?: string; rtt?: number };
};

/** Advisory hints stay on this device. Missing APIs are normal on mobile Safari. */
export function driverPowerBudget() {
  const device = navigator as Device;
  let battery: Battery | undefined;
  // The optional battery API may be blocked synchronously by policy.
  void Promise.resolve().then(() => device.getBattery?.()).then(value => {
    battery = value;
  }).catch(() => { /* No battery hint. */ });
  return () => {
    const link = device.connection;
    if (battery && !battery.charging && battery.level <= 0.2) return 'Low battery';
    if (link?.saveData || link?.effectiveType?.endsWith('2g') || (link?.rtt ?? 0) >= 800) return 'Limited network';
    return null;
  };
}

/** Never project positions or synthesize stationary heartbeats. Only a new
 * capture can be scheduled. Compare displacement to the last acknowledged
 * sample so jitter cannot induce a burst of faster transmissions. */
export function driverCadence(fix: Fix, previous: Fix | null, constrained: string | null, baseMs: number, poorAccuracyM: number) {
  const normal = Math.max(3000, Number.isFinite(baseMs) ? baseMs : 5000);
  const distance = previous ? haversineMeters(fix, previous) : 0;
  const elapsed = previous ? (fix.timestampMs - previous.timestampMs) / 1000 : 0;
  const noise = previous ? previous.accuracyM + fix.accuracyM : 0;
  const limits = TELEMETRY_LIMITS;
  if (fix.accuracyM > limits.maxAccuracyM) {
    return { delay: null, reason: 'Accuracy outside the sharing limit. Waiting for a clearer fix.' };
  }
  if (previous && distance > limits.maxSpeedMps * elapsed + noise) {
    return { delay: null, reason: 'GPS jumped too far. Waiting for a consistent fix.' };
  }
  const speed = fix.speedMps ?? (elapsed > 0 && distance > noise ? (distance - noise) / elapsed : 0);
  const moving = speed >= 1 || distance > noise;
  if (constrained) {
    const delay = moving ? Math.max(5000, normal) : Math.max(normal, Math.min(15_000, normal * 2));
    return { delay, reason: constrained };
  }
  if (fix.accuracyM > poorAccuracyM) {
    return { delay: Math.max(5000, normal), reason: 'Weak GPS' };
  }
  if (speed >= 5) return { delay: 3000, reason: 'Moving' };
  if (moving) return { delay: 4000, reason: 'Moving' };
  return { delay: normal, reason: 'Regular' };
}
