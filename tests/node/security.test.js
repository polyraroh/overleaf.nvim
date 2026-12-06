'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cookieForUrl, validateRequestUrl, validateSocketUrl } = require('../../node/security');

function withEnvironment(values, callback) {
  const keys = Object.keys(values);
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { callback(); }
  finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('rejects sending a cookie to a different origin', () => {
  withEnvironment({ OVERLEAF_URL: 'https://www.overleaf.com', OVERLEAF_ALLOW_INSECURE_HTTP: '0' }, () => {
    assert.throws(() => validateRequestUrl('https://attacker.example/upload', 'session=secret'), { code: 'COOKIE_ORIGIN' });
  });
});

test('rejects cleartext requests to non-loopback hosts by default', () => {
  withEnvironment({ OVERLEAF_URL: 'https://www.overleaf.com', OVERLEAF_ALLOW_INSECURE_HTTP: '0' }, () => {
    assert.throws(() => validateRequestUrl('http://attacker.example/resource'), { code: 'INSECURE_HTTP' });
    assert.throws(() => validateRequestUrl('http://attacker.example/resource', 'session=secret'), { code: 'INSECURE_HTTP' });
  });
});

test('allows local HTTP mocks but still binds cookies to the exact origin', () => {
  withEnvironment({ OVERLEAF_URL: 'http://127.0.0.1:4321', OVERLEAF_ALLOW_INSECURE_HTTP: '0' }, () => {
    assert.equal(validateRequestUrl('http://127.0.0.1:4321/project', 'session=secret').port, '4321');
    assert.throws(() => validateRequestUrl('http://127.0.0.1:4322/project', 'session=secret'), { code: 'COOKIE_ORIGIN' });
    assert.equal(validateSocketUrl('ws://127.0.0.1:4321/socket.io').protocol, 'ws:');
  });
});

test('permits explicitly trusted insecure servers without weakening cookie origin checks', () => {
  withEnvironment({ OVERLEAF_URL: 'http://self-hosted.example', OVERLEAF_ALLOW_INSECURE_HTTP: '1' }, () => {
    assert.equal(validateRequestUrl('http://self-hosted.example/project', 'session=secret').hostname, 'self-hosted.example');
    assert.throws(() => validateRequestUrl('http://other.example/project', 'session=secret'), { code: 'COOKIE_ORIGIN' });
  });
});

test('downloads may omit cookies for other HTTPS origins', () => {
  withEnvironment({ OVERLEAF_URL: 'https://www.overleaf.com', OVERLEAF_ALLOW_INSECURE_HTTP: '0' }, () => {
    assert.equal(cookieForUrl('https://cdn.example/file.pdf', 'session=secret'), undefined);
    assert.equal(cookieForUrl('https://www.overleaf.com/file.pdf', 'session=secret'), 'session=secret');
  });
});