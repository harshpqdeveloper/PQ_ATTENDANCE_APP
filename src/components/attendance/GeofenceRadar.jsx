import { useId } from 'react';
import { bearingDegrees, distanceMeters } from '../../lib/geo';

/**
 * Visual of the office geofence with the user's live position.
 * The allowed radius is the inner ring; positions further away are clamped
 * to the edge.
 */
export function GeofenceRadar({ office, position, radius, maxAccuracy, size = 180, compact = false }) {
  const uid = useId().replace(/:/g, '');
  const C = 100;
  const R = 56; // px for the allowed radius
  const MAX = 88;
  const scale = R / Math.max(radius || 100, 1);

  let dot = null;
  if (office && position) {
    const { latitude, longitude, accuracy } = position.coords;
    const d = distanceMeters(office.latitude, office.longitude, latitude, longitude);
    const b = (bearingDegrees(office.latitude, office.longitude, latitude, longitude) * Math.PI) / 180;
    const r = Math.min(d * scale, MAX);
    const inside = d <= radius;
    const accurate = accuracy <= maxAccuracy;
    dot = {
      x: C + r * Math.sin(b),
      y: C - r * Math.cos(b),
      acc: Math.min(accuracy * scale, MAX),
      color: inside && accurate ? '#10b981' : inside ? '#f59e0b' : '#f43f5e',
    };
  }

  return (
    <svg viewBox="0 0 200 200" width={size} height={size} className="shrink-0" role="img" aria-label="Office geofence map">
      <defs>
        <radialGradient id={`${uid}-bg`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#eff6ff" />
          <stop offset="100%" stopColor="#ffffff" />
        </radialGradient>
        <radialGradient id={`${uid}-zone`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.06" />
        </radialGradient>
        <linearGradient id={`${uid}-sweep`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#3b82f6" stopOpacity="0" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity="0.18" />
        </linearGradient>
      </defs>
      <circle cx={C} cy={C} r={96} fill={`url(#${uid}-bg)`} stroke="#dbeafe" />
      <circle cx={C} cy={C} r={76} fill="none" stroke="#dbeafe" strokeDasharray="2 5" />
      {!compact && <circle cx={C} cy={C} r={30} fill="none" stroke="#dbeafe" strokeDasharray="2 5" />}

      {/* Rotating scan */}
      <g style={{ transformOrigin: '100px 100px', animation: 'spin 6s linear infinite' }}>
        <path d={`M${C} ${C} L${C + 96} ${C} A96 96 0 0 0 ${C + 96 * Math.cos(Math.PI / 5)} ${C - 96 * Math.sin(Math.PI / 5)} Z`} fill={`url(#${uid}-sweep)`} />
      </g>

      {/* Allowed zone */}
      <circle cx={C} cy={C} r={R} fill={`url(#${uid}-zone)`} stroke="#3b82f6" strokeOpacity="0.6" strokeWidth="1.5" />
      {!compact && (
        <>
          <text x={C} y={14} textAnchor="middle" fontSize="9" fontWeight="700" fill="#93c5fd">N</text>
          <text x={C} y={C + R + 12} textAnchor="middle" fontSize="9" fill="#2563eb" fontWeight="700">{radius} m</text>
        </>
      )}

      {/* Office */}
      <circle cx={C} cy={C} r={9} fill="#0e1d42" stroke="white" strokeWidth="2.5" />
      <circle cx={C} cy={C} r={3} fill="#93c5fd" />

      {dot && (
        <g>
          <circle cx={dot.x} cy={dot.y} r={Math.max(dot.acc, 6)} fill={dot.color} fillOpacity="0.14" stroke={dot.color} strokeOpacity="0.35" />
          <circle cx={dot.x} cy={dot.y} r={7} fill={dot.color} stroke="white" strokeWidth="3">
            <animate attributeName="r" values="7;8.5;7" dur="2s" repeatCount="indefinite" />
          </circle>
        </g>
      )}
    </svg>
  );
}
