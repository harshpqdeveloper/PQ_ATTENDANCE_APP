import { useEffect, useMemo, useState } from 'react';
import { Building2, CalendarHeart, Clock3, Crosshair, ExternalLink, MapPin, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Input, Textarea } from '../../components/ui/Field';
import { Alert, EmptyState, PageLoader } from '../../components/ui/Feedback';
import { PageHeader } from '../../components/ui/Layout';
import { GeofenceRadar } from '../../components/attendance/GeofenceRadar';
import { acquirePosition, distanceMeters, formatDistance, mapsUrl } from '../../lib/geo';
import { errorMessage } from '../../lib/errors';
import { WEEKDAY_SHORT } from '../../lib/config';
import { formatDateKey, weekdayShort } from '../../lib/time';

// "Use my current location" only fills the form with readings at least this accurate.
const MAX_CAPTURE_ACCURACY_M = 50;

const toForm = (s) => ({
  office_name: s.office_name ?? '',
  address: s.address ?? '',
  latitude: String(s.latitude ?? ''),
  longitude: String(s.longitude ?? ''),
  radius_m: String(s.radius_m ?? 100),
  max_accuracy_m: String(s.max_accuracy_m ?? 50),
  max_location_age_s: String(s.max_location_age_s ?? 120),
  work_start_time: (s.work_start_time ?? '10:00').slice(0, 5),
  work_end_time: (s.work_end_time ?? '19:00').slice(0, 5),
  late_grace_minutes: String(s.late_grace_minutes ?? 15),
  weekly_off_days: s.weekly_off_days ?? [0],
});

function validate(f) {
  const e = {};
  const num = (v) => (v === '' || v === null ? NaN : Number(v));
  const lat = num(f.latitude);
  const lng = num(f.longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) e.latitude = 'Latitude must be between -90 and 90';
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) e.longitude = 'Longitude must be between -180 and 180';
  const r = num(f.radius_m);
  if (!Number.isInteger(r) || r < 10 || r > 2000) e.radius_m = 'Whole number between 10 and 2000';
  const a = num(f.max_accuracy_m);
  if (!Number.isInteger(a) || a < 5 || a > 500) e.max_accuracy_m = 'Whole number between 5 and 500';
  const age = num(f.max_location_age_s);
  if (!Number.isInteger(age) || age < 0 || age > 3600) e.max_location_age_s = 'Whole number between 0 and 3600';
  const g = num(f.late_grace_minutes);
  if (!Number.isInteger(g) || g < 0 || g > 240) e.late_grace_minutes = 'Whole number between 0 and 240';
  if (!f.work_start_time) e.work_start_time = 'Required';
  if (!f.work_end_time) e.work_end_time = 'Required';
  if (f.work_start_time && f.work_end_time && f.work_end_time <= f.work_start_time) e.work_end_time = 'Must be after start time';
  if (!f.office_name.trim()) e.office_name = 'Required';
  return e;
}

function HolidaysCard() {
  const { holidays, refresh, todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPast, setShowPast] = useState(false);

  const list = useMemo(
    () => holidays.filter((h) => showPast || h.holiday_date >= today.slice(0, 4) + '-01-01'),
    [holidays, showPast, today],
  );

  const add = async (e) => {
    e.preventDefault();
    if (!date || name.trim().length < 2) {
      toast.warning('Enter a date and a holiday name.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from('holidays').insert({ holiday_date: date, name: name.trim() });
      if (error) throw error.code === '23505' ? new Error('A holiday already exists on that date.') : error;
      setDate('');
      setName('');
      await refresh();
      toast.success('Holiday added.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (h) => {
    setBusy(true);
    try {
      const { error } = await supabase.from('holidays').delete().eq('id', h.id);
      if (error) throw error;
      await refresh();
      toast.success(`${h.name} removed.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Company holidays"
        subtitle="Holidays are not counted as absent days"
        icon={CalendarHeart}
        actions={
          <button type="button" onClick={() => setShowPast((s) => !s)} className="text-xs font-semibold text-brand-600 hover:text-brand-700">
            {showPast ? 'Hide previous years' : 'Show previous years'}
          </button>
        }
      />
      <form onSubmit={add} className="grid grid-cols-1 gap-3 border-b border-slate-100 p-5">
        <Input label="Holiday name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Diwali" />
        <div className="flex items-end gap-3">
          <Input type="date" label="Date" value={date} onChange={(e) => setDate(e.target.value)} fieldClassName="flex-1" />
          <Button type="submit" icon={Plus} loading={busy}>Add</Button>
        </div>
      </form>
      {list.length === 0 ? (
        <EmptyState icon={CalendarHeart} title="No holidays added" className="py-8" />
      ) : (
        <ul className="scrollbar-thin max-h-80 divide-y divide-slate-100 overflow-y-auto">
          {list.map((h) => (
            <li key={h.id} className={`flex items-center justify-between gap-3 px-5 py-2.5 ${h.holiday_date < today ? 'opacity-60' : ''}`}>
              <div>
                <p className="text-sm font-medium text-slate-900">{h.name}</p>
                <p className="text-xs text-slate-500">{formatDateKey(h.holiday_date)} · {weekdayShort(h.holiday_date)}</p>
              </div>
              <Button variant="ghost" size="xs" icon={Trash2} className="text-rose-600 hover:bg-rose-50" onClick={() => remove(h)} disabled={busy} aria-label={`Remove ${h.name}`} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function SettingsPage() {
  const { settings, refresh } = useOffice();
  const toast = useToast();
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [myPos, setMyPos] = useState(null);

  useEffect(() => {
    if (settings) setForm(toForm(settings));
  }, [settings]);

  if (!form) return <PageLoader />;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggleDay = (d) =>
    setForm((f) => ({ ...f, weekly_off_days: f.weekly_off_days.includes(d) ? f.weekly_off_days.filter((x) => x !== d) : [...f.weekly_off_days, d].sort() }));

  const useCurrentLocation = async () => {
    setLocating(true);
    try {
      const pos = await acquirePosition({ targetAccuracy: 15, maxWaitMs: 30000 });
      setMyPos(pos);
      const acc = Math.round(pos.coords.accuracy);
      // Never overwrite the office location with a rough (Wi-Fi / IP based) fix.
      if (acc > MAX_CAPTURE_ACCURACY_M) {
        toast.error(
          `Your device location is only accurate to ±${acc} m, so the office coordinates were NOT changed. Use a phone with GPS while standing in the office, or type the coordinates manually.`,
          { title: 'Location too inaccurate', duration: 10000 },
        );
        return;
      }
      // Nor with an old position the phone had cached (no fresh GPS fix arrived).
      if (pos.verification?.cached) {
        toast.error(
          'Your phone returned an old (cached) location instead of a fresh GPS fix, so the office coordinates were NOT changed. Turn on precise location, wait a few seconds and try again.',
          { title: 'Location not fresh', duration: 10000 },
        );
        return;
      }
      setForm((f) => ({ ...f, latitude: pos.coords.latitude.toFixed(7), longitude: pos.coords.longitude.toFixed(7) }));
      toast.success(`Coordinates captured (±${acc} m). Review them and click Save settings.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLocating(false);
    }
  };

  const save = async () => {
    const v = validate(form);
    setErrors(v);
    if (Object.keys(v).length) {
      toast.error('Please fix the highlighted fields.');
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase
        .from('office_settings')
        .update({
          office_name: form.office_name.trim(),
          address: form.address.trim(),
          latitude: Number(form.latitude),
          longitude: Number(form.longitude),
          radius_m: Number(form.radius_m),
          max_accuracy_m: Number(form.max_accuracy_m),
          max_location_age_s: Number(form.max_location_age_s),
          work_start_time: form.work_start_time,
          work_end_time: form.work_end_time,
          late_grace_minutes: Number(form.late_grace_minutes),
          weekly_off_days: form.weekly_off_days,
        })
        .eq('id', 1)
        .select()
        .single();
      if (error) throw error;
      await refresh();
      toast.success('Settings saved. New rules apply to the next punch.', { title: 'Office settings updated' });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const lat = Number(form.latitude);
  const lng = Number(form.longitude);
  const coordsOk = Number.isFinite(lat) && Number.isFinite(lng) && form.latitude !== '' && form.longitude !== '';
  const myDistance = myPos && coordsOk ? distanceMeters(lat, lng, myPos.coords.latitude, myPos.coords.longitude) : null;

  return (
    <div>
      <PageHeader
        eyebrow="System"
        title="Settings"
        subtitle="Office location, geofence, GPS rules and working hours. Changes are audited."
        actions={<Button icon={Save} loading={saving} onClick={save}>Save settings</Button>}
      />

      <div className="grid grid-cols-1 gap-5 sm:gap-6 xl:grid-cols-3">
        <div className="space-y-5 sm:space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Office location & geofence" subtitle="Attendance is accepted only inside this circle" icon={MapPin} />
            <div className="grid grid-cols-1 gap-5 p-4 sm:p-5 md:grid-cols-[1fr_auto]">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input label="Latitude" required inputMode="decimal" value={form.latitude} onChange={set('latitude')} error={errors.latitude} className="font-mono" />
                <Input label="Longitude" required inputMode="decimal" value={form.longitude} onChange={set('longitude')} error={errors.longitude} className="font-mono" />
                <Input label="Allowed radius (metres)" required type="number" min={10} max={2000} value={form.radius_m} onChange={set('radius_m')} error={errors.radius_m} hint="Default 100 m" />
                <div className="flex flex-col justify-end gap-2">
                  <Button type="button" variant="soft" icon={Crosshair} loading={locating} onClick={useCurrentLocation}>Use my current location</Button>
                  {coordsOk && (
                    <a href={mapsUrl(lat, lng)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-brand-600 hover:underline">
                      Verify on Google Maps <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
              </div>
              <div className="flex flex-col items-center gap-2">
                <GeofenceRadar
                  office={coordsOk ? { latitude: lat, longitude: lng } : null}
                  position={myPos}
                  radius={Number(form.radius_m) || 100}
                  maxAccuracy={Number(form.max_accuracy_m) || 50}
                  size={170}
                />
                {myDistance != null && <p className="text-xs text-slate-500">You are {formatDistance(myDistance)} from this point</p>}
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="GPS verification rules" subtitle="Enforced on the server for every punch" icon={ShieldCheck} tone="emerald" />
            <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 sm:p-5">
              <Input
                label="Maximum GPS accuracy (metres)"
                required
                type="number"
                min={5}
                max={500}
                value={form.max_accuracy_m}
                onChange={set('max_accuracy_m')}
                error={errors.max_accuracy_m}
                hint="Readings less accurate than this are rejected. 30–50 m works well for phones."
              />
              <Input
                label="Maximum reading age (seconds)"
                required
                type="number"
                min={0}
                max={3600}
                value={form.max_location_age_s}
                onChange={set('max_location_age_s')}
                error={errors.max_location_age_s}
                hint="Rejects old / replayed readings. 0 disables the check."
              />
              <Alert tone="info" className="sm:col-span-2">
                Browser GPS can be spoofed by determined users with special apps. The attendance system verifies distance, accuracy and freshness on the server, rate-limits attempts and flags suspicious readings in Location logs — review them regularly.
              </Alert>
            </div>
          </Card>

          <Card>
            <CardHeader title="Working hours" subtitle="Used to mark late arrivals and absent days" icon={Clock3} tone="violet" />
            <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-3 sm:p-5">
              <Input label="Work starts (IST)" required type="time" value={form.work_start_time} onChange={set('work_start_time')} error={errors.work_start_time} />
              <Input label="Work ends (IST)" required type="time" value={form.work_end_time} onChange={set('work_end_time')} error={errors.work_end_time} />
              <Input label="Late grace (minutes)" required type="number" min={0} max={240} value={form.late_grace_minutes} onChange={set('late_grace_minutes')} error={errors.late_grace_minutes} />
              <div className="sm:col-span-3">
                <p className="mb-2 text-[13px] font-semibold text-slate-700">Weekly off days</p>
                <div className="grid grid-cols-7 gap-1.5 sm:flex sm:flex-wrap sm:gap-2">
                  {WEEKDAY_SHORT.map((label, d) => {
                    const on = form.weekly_off_days.includes(d);
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => toggleDay(d)}
                        aria-pressed={on}
                        className={`h-10 rounded-xl px-1 text-[13px] font-semibold ring-1 transition sm:px-4 ${on ? 'bg-navy-900 text-white shadow-soft ring-navy-900' : 'bg-white text-slate-600 ring-slate-200 hover:ring-slate-300'}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-slate-500">Employees punching on an off day are still recorded as present.</p>
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-5 sm:space-y-6">
          <Card>
            <CardHeader title="Office" subtitle="Shown to employees on their profile" icon={Building2} tone="amber" />
            <div className="space-y-4 p-4 sm:p-5">
              <Input label="Office name" required value={form.office_name} onChange={set('office_name')} error={errors.office_name} maxLength={120} />
              <Textarea label="Address" value={form.address} onChange={set('address')} maxLength={300} />
            </div>
          </Card>
          <HolidaysCard />
        </div>
      </div>

      <Button icon={Save} size="lg" loading={saving} onClick={save} className="mt-6 w-full xl:hidden">Save settings</Button>
    </div>
  );
}
