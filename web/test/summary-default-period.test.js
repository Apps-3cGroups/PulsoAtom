import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSummaryParams } from '../src/services/summaryFilters.js';
import { resolveSummaryRange } from '../src/services/summaryDates.js';

test('the entry and old bookmarks resolve to the three previous days in Honduras', () => {
  const now = new Date('2026-12-01T22:23:17Z');
  for (const query of [
    '',
    'reviewSelection=review94&completion=both',
    'reviewSelection=review94&from=2026-11-17&to=2026-11-19',
    'reviewSelection=all&from=2026-11-17&to=2026-11-19&completion=both&meetingPeriod=meeting-six-20261125',
    'reviewSelection=all&from=2026-11-17&to=2026-11-19',
    'reviewSelection=all&from=2026-11-04&to=2026-11-06&completion=both',
  ]) {
    const params = new URLSearchParams(query);
    assert.equal(cleanSummaryParams(params).size, 0, query);
    assert.equal(params.toString(), query);
    assert.deepEqual(resolveSummaryRange({ ...Object.fromEntries(cleanSummaryParams(params)), mode: 'real', now }),
      { from: '2026-11-28', to: '2026-11-30', preset: 3, totalDays: 3 });
  }
});

test('normal date, country and exception parameters survive URL cleanup', () => {
  const query = 'from=2026-11-10&to=2026-11-12&country=HN&figures=&reviewSelection=all&completion=both';
  assert.deepEqual(Object.fromEntries(cleanSummaryParams(new URLSearchParams(query))),
    { from: '2026-11-10', to: '2026-11-12', countries: 'HN', figures: '' });
  assert.equal(cleanSummaryParams(new URLSearchParams('from=2026-11-17&to=2026-11-19')).get('from'), '2026-11-17');
  assert.equal(cleanSummaryParams(new URLSearchParams('days=30&completion=both')).get('days'), '30');
});
