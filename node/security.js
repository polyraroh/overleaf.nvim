'use strict';

const net = require('node:net');

const DEFAULT_BASE_URL = 'https://www.overleaf.com';
const HTTP_PROTOCOLS = new Set(['http:', 'https:']);
const SOCKET_PROTOCOLS = new Set(['ws:', 'wss:']);

function originOf(url) {
  const protocol = url.protocol === 'ws:' ? 'http:' : url.protocol === 'wss:' ? 'https:' : url.protocol;
  return protocol + '//' + url.host;
}

function isLoopback(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  return net.isIP(host) === 4 && Number(host.split('.')[0]) === 127;
}

function validateUrl(input, protocols) {
  const url = input instanceof URL ? new URL(input.href) : new URL(input);
  if (!protocols.has(url.protocol) || url.username || url.password) {
    throw Object.assign(new Error('Request URL must use HTTP(S) or WebSocket without embedded credentials'), {
      code: 'UNSAFE_URL',
    });
  }
  if ((url.protocol === 'http:' || url.protocol === 'ws:')
    && !isLoopback(url.hostname) && process.env.OVERLEAF_ALLOW_INSECURE_HTTP !== '1') {
    throw Object.assign(new Error('Insecure HTTP is disabled; use HTTPS or explicitly allow a trusted server'), {
      code: 'INSECURE_HTTP',
    });
  }
  return url;
}

function validateCookieOrigin(url, cookie) {
  if (cookie) {
    const base = validateUrl(process.env.OVERLEAF_URL || DEFAULT_BASE_URL, HTTP_PROTOCOLS);
    if (originOf(url) !== originOf(base)) {
      throw Object.assign(new Error('Refusing to send the Overleaf cookie to a different origin'), {
        code: 'COOKIE_ORIGIN',
      });
    }
  }
}

function validateRequestUrl(input, cookie) {
  const url = validateUrl(input, HTTP_PROTOCOLS);
  validateCookieOrigin(url, cookie);
  return url;
}

function validateSocketUrl(input, cookie) {
  const url = validateUrl(input, SOCKET_PROTOCOLS);
  validateCookieOrigin(url, cookie);
  return url;
}

function cookieForUrl(input, cookie) {
  const url = validateRequestUrl(input);
  if (!cookie) return undefined;
  const base = validateUrl(process.env.OVERLEAF_URL || DEFAULT_BASE_URL, HTTP_PROTOCOLS);
  return originOf(url) === originOf(base) ? cookie : undefined;
}

module.exports = { cookieForUrl, validateRequestUrl, validateSocketUrl };