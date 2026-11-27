import { bearingDegrees, distanceMeters } from '../../lib/geo';

/**
 * Visual of the office geofence with the user's live position.
 * The allowed radius is drawn as the inner ring; positions further away are
 * clamped to the edge with a direction indicator.
 */
export function GeofenceRadar({ office, position, radius, maxAccuracy, size = 180 }) {
  const C = 100;
  const R = 58; // px for the allowed radius
  const MAX = 90;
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
      clamped: d * scale > MAX,
      color: inside && accurate ? '#10b981' : inside ? '#f59e0b' : '#f43f5e',
    };
  }

  return (
    <svg viewBox="0 0 200 200" width={size} height={size} className="shrink-0" role="img" aria-label="Office geofence map">
      <defs>
        <radialGradient id="radar-bg" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#e3efff" />
          <stop offset="100%" stopColor="#f7faff" />
        </radialGradient>
      </defs>
      <circle cx={C} cy={C} r={96} fill="url(#radar-bg)" stroke="#d9e3f5" />
      <circle cx={C} cy={C} r={MAX - 12} fill="none" stroke="#c9e0ff" strokeDasharray="2 4" />
      <line x1={C} y1={6} x2={C} y2={194} stroke="#e3efff" />
      <line x1={6} y1={C} x2={194} y2={C} stroke="#e3efff" />
      <text x={C} y={16} textAnchor="middle" fontSize="9" fontWeight="600" fill="#84a1d9">N</text>

      {/* Allowed zone */}
      <circle cx={C} cy={C} r={R} fill="#3b86f3" fillOpacity="0.10" stroke="#3b86f3" strokeOpacity="0.55" strokeWidth="1.5" />
      <text x={C} y={C + R + 11} textAnchor="middle" fontSize="8.5" fill="#2469d6" fontWeight="600">{radius} m</text>

      {/* Office */}
      <circle cx={C} cy={C} r={7} fill="#0d1f45" />
      <path d={`M${C - 3} ${C + 1} L${C} ${C - 3} L${C + 3} ${C + 1} Z`} fill="#9cc6ff" />

      {dot && (
        <g>
          <circle cx={dot.x} cy={dot.y} r={Math.max(dot.acc, 5)} fill={dot.color} fillOpacity="0.14" stroke={dot.color} strokeOpacity="0.35" />
          <circle cx={dot.x} cy={dot.y} r={6} fill={dot.color} stroke="white" strokeWidth="2.5">
            <animate attributeName="r" values="6;7.5;6" dur="2s" repeatCount="indefinite" />
          </circle>
          {dot.clamped && (
            <text x={dot.x} y={dot.y - 11} textAnchor="middle" fontSize="8" fontWeight="700" fill={dot.color}>far</text>
          )}
        </g>
      )}
    </svg>
  );
}
