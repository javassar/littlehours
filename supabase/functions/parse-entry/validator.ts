/**
 * Milestone 2.1 & 3.7: In-code validation for Gemini parse-entry responses
 */

export interface RawSegment {
  start_time: string;
  end_time: string;
  activity_label: string;
  category: string;
  company?: string[];
}

export interface ParseResponse {
  status: 'parsed' | 'needs_clarification';
  question?: string | null;
  segments?: RawSegment[];
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  sanitizedSegments?: RawSegment[];
}

const ONE_MINUTE_MS = 60 * 1000;
const EXPLICIT_OFFSET_REGEX = /(Z|[+-]\d{2}:?\d{2})$/i;

function resolveValidTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'America/Phoenix';
  }
}

/**
 * Extracts and normalizes an explicit ISO 8601 timezone suffix ("Z", "+00:00", "-07:00").
 * Returns null if no explicit offset is present.
 */
export function extractIsoOffset(isoStr: string): string | null {
  if (typeof isoStr !== 'string') return null;
  const match = isoStr.trim().match(EXPLICIT_OFFSET_REGEX);
  if (!match) return null;
  const raw = match[1];
  if (raw.toUpperCase() === 'Z') return 'Z';
  if (raw.length === 5) {
    return `${raw.slice(0, 3)}:${raw.slice(3)}`;
  }
  return raw;
}

/**
 * Computes the UTC offset string (e.g. "-07:00", "+05:30", "+00:00") for a Date instant in a given IANA timezone.
 */
export function getTimeZoneOffsetString(date: Date, timeZone: string): string {
  const safeTz = resolveValidTimeZone(timeZone);
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value]));
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = parts.hour === '24' ? 0 : Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);

  const zonedAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const instantTruncatedMs = date.getTime() - date.getUTCMilliseconds();
  const offsetMinutes = Math.round((zonedAsUtcMs - instantTruncatedMs) / 60000);

  const sign = offsetMinutes < 0 ? '-' : '+';
  const absMin = Math.abs(offsetMinutes);
  const offH = String(Math.floor(absMin / 60)).padStart(2, '0');
  const offM = String(absMin % 60).padStart(2, '0');
  return `${sign}${offH}:${offM}`;
}

/**
 * Formats a Date or ISO timestamp string into an ISO 8601 string in the target IANA timezone
 * with its true local UTC offset (e.g. "2026-12-03T22:11:25.774-07:00").
 */
export function formatIsoInTimeZone(isoOrDate: string | Date, timeZone: string = 'America/Phoenix'): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (isNaN(date.getTime())) {
    return typeof isoOrDate === 'string' ? isoOrDate : '';
  }

  const safeTz = resolveValidTimeZone(timeZone);
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value]));
  const year = parts.year;
  const month = parts.month;
  const day = parts.day;
  const hour = parts.hour === '24' ? '00' : parts.hour;
  const minute = parts.minute;
  const second = parts.second;

  const ms = date.getUTCMilliseconds();
  const msPart = ms > 0 ? `.${String(ms).padStart(3, '0')}` : '';
  const offsetStr = getTimeZoneOffsetString(date, safeTz);

  return `${year}-${month}-${day}T${hour}:${minute}:${second}${msPart}${offsetStr}`;
}

function isOffsetMatchingTimeZone(isoStr: string, instant: Date, timeZone: string): { ok: boolean; actual: string | null; expected: string } {
  const actual = extractIsoOffset(isoStr);
  const expected = getTimeZoneOffsetString(instant, timeZone);
  if (!actual) {
    return { ok: false, actual: null, expected };
  }
  if (expected === '+00:00') {
    const ok = actual === 'Z' || actual === '+00:00' || actual === '-00:00';
    return { ok, actual, expected };
  }
  return { ok: actual === expected, actual, expected };
}

export function validateParseResult(
  result: unknown,
  windowStartStr: string,
  windowEndStr: string,
  allowedCategories: string[] | Array<{ name: string; description?: string }>,
  options?: {
    onVacation?: boolean;
    companyUsed?: string[];
    timeZone?: string;
  }
): ValidationResult {
  if (!result || typeof result !== 'object') {
    return { valid: false, error: 'Model reply is not a valid JSON object.' };
  }

  const res = result as Partial<ParseResponse>;

  if (res.status !== 'parsed' && res.status !== 'needs_clarification') {
    return {
      valid: false,
      error: `Invalid status: '${res.status}'. Expected 'parsed' or 'needs_clarification'.`,
    };
  }

  // 1. Clarification flow
  if (res.status === 'needs_clarification') {
    if (!res.question || typeof res.question !== 'string' || res.question.trim().length === 0) {
      return {
        valid: false,
        error: "Status is 'needs_clarification' but no question was provided.",
      };
    }
    return { valid: true };
  }

  // 2. Parsed flow: segments validation
  const segments = res.segments;
  if (!Array.isArray(segments) || segments.length === 0) {
    return {
      valid: false,
      error: "Status is 'parsed' but segments array is empty or missing.",
    };
  }

  const timeZone = options?.timeZone;
  const effectiveWindowStartStr = timeZone ? formatIsoInTimeZone(windowStartStr, timeZone) : windowStartStr;
  const effectiveWindowEndStr = timeZone ? formatIsoInTimeZone(windowEndStr, timeZone) : windowEndStr;

  const windowStart = new Date(effectiveWindowStartStr).getTime();
  const windowEnd = new Date(effectiveWindowEndStr).getTime();

  if (isNaN(windowStart) || isNaN(windowEnd) || windowEnd <= windowStart) {
    return { valid: false, error: 'Invalid window start/end timestamps provided.' };
  }

  // Normalize allowed categories list (handles both string[] and CategoryItem[])
  const categoryNames = allowedCategories.map((c) =>
    typeof c === 'string' ? c.trim().toLowerCase() : c.name.trim().toLowerCase()
  );
  const normalizedCategories = new Set(categoryNames);

  const companyUsed = options?.companyUsed || [];
  const onVacation = Boolean(options?.onVacation);

  const sanitizedSegments: RawSegment[] = [];

  // Validate each segment
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (!s || typeof s !== 'object') {
      return { valid: false, error: `Segment #${i + 1} is not an object.` };
    }

    if (!s.activity_label || typeof s.activity_label !== 'string' || s.activity_label.trim().length === 0) {
      return { valid: false, error: `Segment #${i + 1} is missing an activity_label.` };
    }

    if (!s.category || typeof s.category !== 'string') {
      return { valid: false, error: `Segment #${i + 1} is missing a category.` };
    }

    let finalCategory = s.category.trim().toLowerCase();

    // Milestone 3.7: If on_vacation is true, set every segment's category to "vacation" in code
    if (onVacation) {
      finalCategory = 'vacation';
    } else if (!normalizedCategories.has(finalCategory)) {
      return {
        valid: false,
        error: `Segment #${i + 1} has category '${s.category}' which is not in the allowed category list.`,
      };
    }

    if (!extractIsoOffset(s.start_time) || !extractIsoOffset(s.end_time)) {
      return {
        valid: false,
        error: `Segment #${i + 1} start_time (${s.start_time}) or end_time (${s.end_time}) is missing an explicit UTC offset.`,
      };
    }

    const segStartDate = new Date(s.start_time);
    const segEndDate = new Date(s.end_time);
    const segStart = segStartDate.getTime();
    const segEnd = segEndDate.getTime();

    if (isNaN(segStart) || isNaN(segEnd)) {
      return {
        valid: false,
        error: `Segment #${i + 1} has invalid start_time or end_time timestamps.`,
      };
    }

    if (timeZone) {
      const startOffsetCheck = isOffsetMatchingTimeZone(s.start_time, segStartDate, timeZone);
      if (!startOffsetCheck.ok) {
        return {
          valid: false,
          error: `Segment #${i + 1} start_time (${s.start_time}) uses offset '${startOffsetCheck.actual}' instead of the ${timeZone} local offset (${startOffsetCheck.expected}). Keep the user's stated local clock times and use offset ${startOffsetCheck.expected}.`,
        };
      }
      const endOffsetCheck = isOffsetMatchingTimeZone(s.end_time, segEndDate, timeZone);
      if (!endOffsetCheck.ok) {
        return {
          valid: false,
          error: `Segment #${i + 1} end_time (${s.end_time}) uses offset '${endOffsetCheck.actual}' instead of the ${timeZone} local offset (${endOffsetCheck.expected}). Keep the user's stated local clock times and use offset ${endOffsetCheck.expected}.`,
        };
      }
    }

    if (segEnd <= segStart) {
      return {
        valid: false,
        error: `Segment #${i + 1} end_time (${s.end_time}) is not after start_time (${s.start_time}).`,
      };
    }

    // Milestone 3.7: Validate and sanitize company array
    // - Trim each name, drop empty ones
    // - Allow at most 8 names and at most 40 characters per name
    // - Remove duplicates ignoring case
    // - When a returned name matches a name in company_used ignoring case, replace with stored spelling
    const rawCompany = Array.isArray(s.company) ? s.company : [];
    const sanitizedCompany: string[] = [];
    const seenLower = new Set<string>();

    for (const rawName of rawCompany) {
      if (typeof rawName !== 'string') continue;
      const trimmed = rawName.trim();
      if (!trimmed || trimmed.length > 40) continue;

      const lower = trimmed.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);

      // Match against company_used ignoring case
      const matchedCanonical = companyUsed.find((c) => c.trim().toLowerCase() === lower);
      sanitizedCompany.push(matchedCanonical ? matchedCanonical.trim() : trimmed);

      if (sanitizedCompany.length >= 8) break;
    }

    sanitizedSegments.push({
      start_time: s.start_time,
      end_time: s.end_time,
      activity_label: s.activity_label.trim().toLowerCase(),
      category: finalCategory,
      company: sanitizedCompany,
    });
  }

  // Check chronological sorting and contiguity
  for (let i = 0; i < sanitizedSegments.length; i++) {
    const segStart = new Date(sanitizedSegments[i].start_time).getTime();
    const segEnd = new Date(sanitizedSegments[i].end_time).getTime();

    if (i > 0) {
      const prevEnd = new Date(sanitizedSegments[i - 1].end_time).getTime();
      const prevStart = new Date(sanitizedSegments[i - 1].start_time).getTime();

      if (segStart < prevStart) {
        return {
          valid: false,
          error: `Segments are not sorted: Segment #${i + 1} starts before Segment #${i}.`,
        };
      }

      // Check contiguous (gap or overlap between consecutive segments <= 1 minute)
      const diff = Math.abs(segStart - prevEnd);
      if (diff > ONE_MINUTE_MS) {
        return {
          valid: false,
          error: `Segments are not contiguous: Segment #${i} ends at ${sanitizedSegments[i - 1].end_time} but Segment #${i + 1} starts at ${sanitizedSegments[i].start_time} (difference of ${Math.round(diff / 1000)}s exceeds 1 minute).`,
        };
      }
    }
  }

  // Check window coverage within 1 minute
  const firstStart = new Date(sanitizedSegments[0].start_time).getTime();
  const lastEnd = new Date(sanitizedSegments[sanitizedSegments.length - 1].end_time).getTime();

  if (Math.abs(firstStart - windowStart) > ONE_MINUTE_MS) {
    return {
      valid: false,
      error: `First segment start (${sanitizedSegments[0].start_time}) does not match window_start (${effectiveWindowStartStr}) within 1 minute.`,
    };
  }

  if (Math.abs(lastEnd - windowEnd) > ONE_MINUTE_MS) {
    return {
      valid: false,
      error: `Last segment end (${sanitizedSegments[sanitizedSegments.length - 1].end_time}) does not match window_end (${effectiveWindowEndStr}) within 1 minute.`,
    };
  }

  const totalSegmentMs = sanitizedSegments.reduce((acc, s) => {
    return acc + (new Date(s.end_time).getTime() - new Date(s.start_time).getTime());
  }, 0);
  const totalWindowMs = windowEnd - windowStart;

  if (Math.abs(totalSegmentMs - totalWindowMs) > ONE_MINUTE_MS) {
    return {
      valid: false,
      error: `Total segment duration (${Math.round(totalSegmentMs / 60000)}m) does not match total window duration (${Math.round(totalWindowMs / 60000)}m) within 1 minute.`,
    };
  }

  return { valid: true, sanitizedSegments };
}
