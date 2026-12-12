import fs from 'fs';
import path from 'path';
import { ROOT_DIR } from './data';

/**
 * The us-atlas map (pre-projected to 975x610 px) with its real borders: no simplifying or smoothing.
 * Only the unused nation outline is dropped to keep the download small.
 */

let cached: string | null = null;

/** The map as a JSON string (read once). */
export function mapJson(): string {
  if (cached) return cached;
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'node_modules', 'us-atlas', 'states-albers-10m.json'), 'utf8'));
  delete raw.objects.nation;
  cached = JSON.stringify(raw);
  return cached;
}
