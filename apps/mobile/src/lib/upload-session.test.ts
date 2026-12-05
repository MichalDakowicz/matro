import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadSession } from './upload-session.ts';

test('ending a session aborts what started under it and gives the next one a fresh signal and retry count', () => {
  const signal = uploadSession.signal(), retry = uploadSession.retry;
  uploadSession.end();
  assert.equal(signal.aborted, true);
  assert.equal(uploadSession.signal().aborted, false);
  assert.notEqual(uploadSession.retry, retry);
});
