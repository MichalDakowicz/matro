import assert from 'node:assert/strict';
import test from 'node:test';
import { loginError } from './login-error.ts';

const serverError = (status: number, message: string) => Object.assign(new Error(message), { status });

test('network failures name the host and explain what to check', () => {
  assert.deepEqual(loginError(new TypeError('Network request failed'), { host: 'matro.local:8485', joining: false }), {
    error: "Couldn't reach matro.local:8485.",
    hint: 'Check your connection and that the server is running.',
  });
});

test('sign-in server errors pair the message with the matching hint', () => {
  assert.deepEqual(loginError(serverError(401, 'Invalid username or password.'), { host: 'matro.local', joining: false }), {
    error: 'Invalid username or password.',
    hint: 'Check your username and password.',
  });
  assert.deepEqual(loginError(serverError(403, 'Forbidden.'), { host: 'matro.local', joining: false }), {
    error: 'Forbidden.',
    hint: 'Check your username and password.',
  });
  assert.deepEqual(loginError(serverError(429, 'Too many requests.'), { host: 'matro.local', joining: false }), {
    error: 'Too many requests.',
    hint: 'Too many attempts. Wait a minute, then try again.',
  });
  assert.deepEqual(loginError(serverError(500, 'Server error.'), { host: 'matro.local', joining: false }), {
    error: 'Server error.',
    hint: '',
  });
});

test('invite signup only shows the invite-code hint when the code failed', () => {
  assert.deepEqual(loginError(serverError(400, 'That invite code is no longer valid.'), { host: 'matro.local', joining: true }), {
    error: 'That invite code is no longer valid.',
    hint: 'Check the invite code. Each code works once; ask whoever runs the server for a new one.',
  });
  assert.deepEqual(loginError(serverError(409, 'That username is already taken.'), { host: 'matro.local', joining: true }), {
    error: 'That username is already taken.',
    hint: '',
  });
  assert.deepEqual(loginError(serverError(401, 'Unauthorized.'), { host: 'matro.local', joining: true }), {
    error: 'Unauthorized.',
    hint: '',
  });
  assert.deepEqual(loginError(serverError(429, 'Too many attempts.'), { host: 'matro.local', joining: true }), {
    error: 'Too many attempts.',
    hint: 'Too many attempts. Wait a minute, then try again.',
  });
});
