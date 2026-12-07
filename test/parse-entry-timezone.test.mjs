/**
 * Test Suite: Timezone ISO-8601 Serialization, Offset Validation, and Prompt v4 Rules
 */

import assert from 'assert';
import fs from 'fs';
import {
  validateParseResult,
  formatIsoInTimeZone,
  extractIsoOffset,
  getTimeZoneOffsetString,
} from '../supabase/functions/parse-entry/validator.ts';
import { SYSTEM_PROMPT, PROMPT_VERSION } from '../supabase/functions/parse-entry/prompt.ts';

console.log('--- Testing parse-entry Timezone Serialization, Validation, and Prompt v4 ---\n');

const CATEGORIES = [
  'work',
  'admin',
  'entertainment',
  'sleep',
  'chores',
  'functional meals',
];

// ==========================================
// 1. formatIsoInTimeZone conversion tests
// ==========================================
console.log('[Check 1] Testing UTC -> local ISO-8601 conversion with actual timezone offset...');

// Bug report example 1: 10:11:25.774 PM MST on Dec 3, 2026 stored in Postgres as UTC
const localEnd1 = formatIsoInTimeZone('2026-12-04T05:11:25.774+00:00', 'America/Phoenix');
assert.strictEqual(localEnd1, '2026-12-03T22:11:25.774-07:00');
assert.strictEqual(new Date(localEnd1).getTime(), new Date('2026-12-04T05:11:25.774Z').getTime());

// Bug report example 2: 10:07 PM MST on Dec 4, 2026 stored as UTC
const localEnd2 = formatIsoInTimeZone('2026-12-05T05:07:00Z', 'America/Phoenix');
assert.strictEqual(localEnd2, '2026-12-04T22:07:00-07:00');

// Midnight MST should format hour as 00, never 24
const localMidnight = formatIsoInTimeZone('2026-12-04T07:00:00Z', 'America/Phoenix');
assert.strictEqual(localMidnight, '2026-12-04T00:00:00-07:00');

// DST-aware timezone: America/Los_Angeles (PST -08:00 in Dec, PDT -07:00 in July)
assert.strictEqual(
  formatIsoInTimeZone('2026-12-04T05:00:00Z', 'America/Los_Angeles'),
  '2026-12-03T21:00:00-08:00'
);
assert.strictEqual(
  formatIsoInTimeZone('2026-07-04T05:00:00Z', 'America/Los_Angeles'),
  '2026-07-03T22:00:00-07:00'
);

// Positive half-hour timezone: Asia/Kolkata (+05:30)
assert.strictEqual(
  formatIsoInTimeZone('2026-12-04T00:00:00Z', 'Asia/Kolkata'),
  '2026-12-04T05:30:00+05:30'
);

// UTC timezone (+00:00)
assert.strictEqual(
  formatIsoInTimeZone('2026-12-04T05:00:00Z', 'UTC'),
  '2026-12-04T05:00:00+00:00'
);

assert.strictEqual(extractIsoOffset('2026-12-03T22:09:00-07:00'), '-07:00');
assert.strictEqual(extractIsoOffset('2026-12-03T22:09:00-0700'), '-07:00');
assert.strictEqual(extractIsoOffset('2026-12-04T05:09:00Z'), 'Z');
assert.strictEqual(extractIsoOffset('2026-12-03T22:09:00'), null);
assert.strictEqual(getTimeZoneOffsetString(new Date('2026-12-04T05:00:00Z'), 'America/Phoenix'), '-07:00');

console.log('✓ formatIsoInTimeZone accurately preserves instants and local dates/offsets.');

// ==========================================
// 2. Validator rejects missing or mismatched offsets
// ==========================================
console.log('\n[Check 2] Testing validator offset checks...');

// Missing explicit offset
const missingOffsetRes = validateParseResult(
  {
    status: 'parsed',
    segments: [
      {
        start_time: '2026-12-03T19:19:00',
        end_time: '2026-12-03T22:11:25.774',
        activity_label: 'sudoku',
        category: 'entertainment',
        company: [],
      },
    ],
  },
  '2026-12-03T19:19:00-07:00',
  '2026-12-03T22:11:25.774-07:00',
  CATEGORIES,
  { timeZone: 'America/Phoenix' }
);
assert.strictEqual(missingOffsetRes.valid, false);
assert(missingOffsetRes.error.includes('missing an explicit UTC offset'));

// Rejects UTC Z/+00:00 when user timezone is America/Phoenix (-07:00),
// catching the bug where LLM labels "10:45am" as "10:45:00+00:00" (3:45 AM local)
const utcHallucinationRes = validateParseResult(
  {
    status: 'parsed',
    segments: [
      {
        start_time: '2026-12-05T05:07:00+00:00',
        end_time: '2026-12-05T10:45:00+00:00',
        activity_label: 'sleeping',
        category: 'sleep',
        company: [],
      },
      {
        start_time: '2026-12-05T10:45:00+00:00',
        end_time: '2026-12-05T20:30:00+00:00',
        activity_label: 'chores',
        category: 'chores',
        company: [],
      },
    ],
  },
  '2026-12-04T22:07:00-07:00',
  '2026-12-05T13:30:00-07:00',
  CATEGORIES,
  { timeZone: 'America/Phoenix' }
);
assert.strictEqual(utcHallucinationRes.valid, false);
assert(utcHallucinationRes.error.includes('America/Phoenix local offset (-07:00)'));

// Validation error message converts UTC window_end into local ISO-8601 when timeZone is supplied
const mismatchWindowRes = validateParseResult(
  {
    status: 'parsed',
    segments: [
      {
        start_time: '2026-12-03T19:19:00-07:00',
        end_time: '2026-12-03T21:00:00-07:00',
        activity_label: 'sudoku',
        category: 'entertainment',
        company: [],
      },
    ],
  },
  '2026-12-04T02:19:00+00:00',
  '2026-12-04T05:11:25.774+00:00',
  CATEGORIES,
  { timeZone: 'America/Phoenix' }
);
assert.strictEqual(mismatchWindowRes.valid, false);
assert(
  mismatchWindowRes.error.includes('2026-12-03T22:11:25.774-07:00'),
  `Expected local window_end in error, got: ${mismatchWindowRes.error}`
);

// Allows Z / +00:00 when user timezone genuinely is UTC
const utcUserRes = validateParseResult(
  {
    status: 'parsed',
    segments: [
      {
        start_time: '2026-12-04T02:00:00Z',
        end_time: '2026-12-04T03:00:00Z',
        activity_label: 'reading',
        category: 'entertainment',
        company: [],
      },
    ],
  },
  '2026-12-04T02:00:00+00:00',
  '2026-12-04T03:00:00+00:00',
  CATEGORIES,
  { timeZone: 'UTC' }
);
assert.strictEqual(utcUserRes.valid, true);

console.log('✓ Validator rejects missing/wrong timezone offsets and formats local window errors.');

// ==========================================
// 3. Bug-report scenarios validate cleanly in local ISO-8601
// ==========================================
console.log('\n[Check 3] Verifying bug-report scenarios...');

// Scenario 1: "played sudoku until 10:09. then cleared emails" in 7:19 PM - 10:11 PM MST
const sudokuWindowStart = formatIsoInTimeZone('2026-12-04T02:19:00+00:00', 'America/Phoenix');
const sudokuWindowEnd = formatIsoInTimeZone('2026-12-04T05:11:25.774+00:00', 'America/Phoenix');
const sudokuVal = validateParseResult(
  {
    status: 'parsed',
    segments: [
      {
        start_time: '2026-12-03T19:19:00-07:00',
        end_time: '2026-12-03T22:09:00-07:00',
        activity_label: 'played sudoku',
        category: 'entertainment',
        company: [],
      },
      {
        start_time: '2026-12-03T22:09:00-07:00',
        end_time: '2026-12-03T22:11:25.774-07:00',
        activity_label: 'cleared emails',
        category: 'admin',
        company: [],
      },
    ],
  },
  sudokuWindowStart,
  sudokuWindowEnd,
  CATEGORIES,
  { timeZone: 'America/Phoenix' }
);
assert.strictEqual(sudokuVal.valid, true, `Sudoku scenario failed: ${sudokuVal.error}`);

// Scenario 2: Overnight window 10:07 PM Dec 4 -> 1:30 PM Dec 5 with explicit morning/afternoon times
const overnightStart = formatIsoInTimeZone('2026-12-05T05:07:00+00:00', 'America/Phoenix');
const overnightEnd = formatIsoInTimeZone('2026-12-05T20:30:00+00:00', 'America/Phoenix');
const overnightVal = validateParseResult(
  {
    status: 'parsed',
    segments: [
      {
        start_time: '2026-12-04T22:07:00-07:00',
        end_time: '2026-12-05T10:45:00-07:00',
        activity_label: 'slept',
        category: 'sleep',
        company: [],
      },
      {
        start_time: '2026-12-05T10:45:00-07:00',
        end_time: '2026-12-05T11:25:00-07:00',
        activity_label: 'chores',
        category: 'chores',
        company: [],
      },
      {
        start_time: '2026-12-05T11:25:00-07:00',
        end_time: '2026-12-05T13:00:00-07:00',
        activity_label: 'lunch',
        category: 'functional meals',
        company: [],
      },
      {
        start_time: '2026-12-05T13:00:00-07:00',
        end_time: '2026-12-05T13:30:00-07:00',
        activity_label: 'emails',
        category: 'admin',
        company: [],
      },
    ],
  },
  overnightStart,
  overnightEnd,
  CATEGORIES,
  { timeZone: 'America/Phoenix' }
);
assert.strictEqual(overnightVal.valid, true, `Overnight scenario failed: ${overnightVal.error}`);

console.log('✓ Bug-report scenarios validate cleanly in local ISO-8601.');

// ==========================================
// 4. parse-entry index.ts and prompt.ts wiring check
// ==========================================
console.log('\n[Check 4] Checking parse-entry/index.ts and prompt.ts v4...');

assert.strictEqual(PROMPT_VERSION, 'v4');
assert(SYSTEM_PROMPT.includes('Never shift or subtract hours from explicit clock times'));
assert(SYSTEM_PROMPT.includes('infer AM or PM'));
assert(SYSTEM_PROMPT.includes('open-ended final clauses'));
assert(SYSTEM_PROMPT.includes('running from the end of the previous segment through window_end'));

const indexSrc = fs.readFileSync('supabase/functions/parse-entry/index.ts', 'utf8');
assert(indexSrc.includes('formatIsoInTimeZone(entry.window_start, timeZone)'));
assert(indexSrc.includes('formatIsoInTimeZone(entry.window_end, timeZone)'));
assert(indexSrc.includes('window_start: localWindowStart'));
assert(indexSrc.includes('window_end: localWindowEnd'));
assert(indexSrc.includes('validateParseResult(attempt1.parsed, localWindowStart, localWindowEnd'));
assert(indexSrc.includes('validateParseResult(attempt2.parsed, localWindowStart, localWindowEnd'));
assert(indexSrc.includes('timeZone,'));

console.log('✓ parse-entry/index.ts and prompt.ts v4 wiring verified.\n');
console.log('All parse-entry timezone & AM/PM inference checks passed!');
