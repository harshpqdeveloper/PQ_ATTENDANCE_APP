import { useEffect, useState } from 'react';
import { useOffice } from '../context/OfficeContext';

/** Server-synchronised current time, re-rendering every `intervalMs`. */
export function useNow(intervalMs = 1000) {
  const { now } = useOffice();
  const [value, setValue] = useState(() => now());

  useEffect(() => {
    setValue(now());
    const id = setInterval(() => setValue(now()), intervalMs);
    return () => clearInterval(id);
  }, [now, intervalMs]);

  return value;
}
