import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeStats, formatMs, formatUs } from '../src/stats.ts';
import { readHidType, readSerialSample } from '../src/protocol.ts';

test('statistics respect edge and capture order, with even median and nearest-rank percentiles', () => {
  const samples = [40, 10, 20, 30].map((latUs) => ({ edge: 'press', latUs }));
  samples.push({ edge: 'release', latUs: 500 });
  const stats = computeStats(samples, 'press');
  assert.equal(stats.count, 4);
  assert.equal(stats.lastUs, 30);
  assert.equal(stats.medianUs, 25);
  assert.equal(stats.p95Us, 40);
  assert.equal(stats.p99Us, 40);
  assert.equal(computeStats([], 'release').count, 0);
});

test('zero is a measurement, not an empty value', () => {
  assert.equal(formatUs(0), '0.0 µs');
  assert.equal(formatMs(0), '0.000 ms');
  assert.equal(formatUs(), '—');
});

test('only valid wire samples reach the plots', () => {
  const good = { edge: 'release', lat_us: 0, poll_us: 125, t0: 0xffffffff, t1: 0 };
  assert.deepEqual(readSerialSample(good), { edge: 'release', latUs: 0, pollUs: 125, t0Ticks: 0xffffffff, t1Ticks: 0 });
  for (const lat_us of [NaN, Infinity, -1, null, '12', undefined]) assert.equal(readSerialSample({ ...good, lat_us }), undefined);
  assert.equal(readSerialSample({ ...good, edge: 'other' }), undefined);
  assert.equal(readSerialSample({ ...good, t0: -1 }).t0Ticks, undefined);
});

test('HID report boundaries are type specific', () => {
  const report = (type, length) => {
    const view = new DataView(new ArrayBuffer(length));
    if (length) view.setUint8(0, type);
    return view;
  };
  assert.equal(readHidType(report(0, 0)), undefined);
  assert.equal(readHidType(report(99, 64)), undefined);
  for (const [type, minimum] of [[1, 15], [2, 10], [3, 12]]) {
    assert.equal(readHidType(report(type, minimum - 1)), undefined);
    assert.equal(readHidType(report(type, minimum)), type);
  }
});
