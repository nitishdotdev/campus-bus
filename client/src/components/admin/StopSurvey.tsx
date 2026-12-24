import { useEffect, useRef, useState } from 'react';
import { isValidPoint } from '../../lib/mapGeometry';

// Field builds only. A single explicit reading stays local until reviewed.
export function StopSurvey({ confirm }: { confirm: (lat: string, lng: string) => void }) {
  const generation = useRef(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [reading, setReading] = useState<GeolocationPosition | null>(null);
  useEffect(() => () => { generation.current++; }, []);

  function capture() {
    const request = ++generation.current;
    setReading(null);
    if (!window.isSecureContext || !navigator.geolocation) {
      setMessage('GPS requires a secure connection and location support.');
      return;
    }
    setPending(true);
    setMessage('Waiting for GPS. Stay at the stop.');
    navigator.geolocation.getCurrentPosition(position => {
      if (request !== generation.current) return;
      setPending(false);
      const { latitude, longitude, accuracy } = position.coords;
      const age = Date.now() - position.timestamp;
      if (!isValidPoint(latitude, longitude) || !(Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 20) || !(age >= -5000 && age <= 10000)) {
        const accText = Number.isFinite(accuracy) ? `±${Math.ceil(accuracy)} m` : 'unknown accuracy';
        const ageText = Number.isFinite(age) ? `${Math.round(age / 1000)}s old` : 'unknown age';
        setMessage(`Reading rejected (${accText}, ${ageText}). Retry outdoors with accuracy within 20 m.`);
        return;
      }
      setReading(position);
      setMessage(`Check this stop at ${latitude.toFixed(6)}, ${longitude.toFixed(6)} (±${Math.ceil(accuracy)} m).`);
    }, error => {
      if (request !== generation.current) return;
      setPending(false);
      setMessage(error.code === 1 ? 'Location denied. Allow access or enter verified coordinates.' : 'GPS unavailable. Retry outdoors.');
    }, { maximumAge: 0, enableHighAccuracy: true, timeout: 15000 });
  }

  return <div>
    <button type="button" className="admin-btn" disabled={pending} onClick={capture}>Capture stop GPS</button>
    <p role="status">{message}</p>
    {reading && <button type="button" className="admin-btn" onClick={() => {
      if (Date.now() - reading.timestamp > 60000) {
        setReading(null);
        setMessage('Reading expired. Capture again at the stop.');
        return;
      }
      confirm(reading.coords.latitude.toFixed(6), reading.coords.longitude.toFixed(6));
      setReading(null);
      setMessage('');
    }}>Confirm stop coordinates</button>}
    {(pending || reading) && <button type="button" className="admin-btn" onClick={() => {
      generation.current++;
      setReading(null);
      setPending(false);
      setMessage('');
    }}>Discard reading</button>}
  </div>;
}
