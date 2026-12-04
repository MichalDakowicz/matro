import test from 'node:test';
import assert from 'node:assert/strict';
import { MOBILE_QUALITIES, isMetered, mobileQualityPreference, qualityFor } from './stream-choice.ts';

test('mobile data and metered Wi-Fi count as metered, everything else does not', () => {
  assert.equal(isMetered({ networkType: 'CELLULAR', connected: true }), true);
  assert.equal(isMetered({ networkType: 'WIFI', connected: true, unmeteredWifi: false }), true);
  assert.equal(isMetered({ networkType: 'WIFI', connected: true, unmeteredWifi: true }), false);
  assert.equal(isMetered({ networkType: 'WIFI', connected: true }), false); // an older build cannot tell: leave quality alone
  assert.equal(isMetered({ networkType: 'ETHERNET', connected: true }), false);
  assert.equal(isMetered({ networkType: 'CELLULAR', connected: false }), false);
  assert.equal(isMetered({}), false);
});

test('the mobile-data quality applies only on a metered network', () => {
  assert.equal(qualityFor({ general: 'original', mobile: '720p', metered: true }), '720p');
  assert.equal(qualityFor({ general: 'original', mobile: '720p', metered: false }), 'original');
  assert.equal(qualityFor({ general: '480p', mobile: 'junk', metered: true }), 'auto');
});

test('mobile data offers the five shared quality segments in order', () => {
  assert.deepEqual(MOBILE_QUALITIES.map(q => q.label), ['Auto', 'Original', '1080p', '720p', '480p']);
  for (const id of ['auto', 'original', '1080p', '720p', '480p']) assert.equal(mobileQualityPreference(id), id);
  for (const id of ['', null, undefined, 3]) assert.equal(mobileQualityPreference(id), 'auto');
});
