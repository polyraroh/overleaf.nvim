'use strict';

const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { cookieForUrl, validateRequestUrl } = require('./security');

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

function buildOutputUrl({ url, baseUrl, pdfDownloadDomain, compileGroup, clsiServerId }) {
  const isRelative = !/^[a-z][a-z\d+.-]*:/i.test(url) && !url.startsWith('//');
  const resolvedUrl = pdfDownloadDomain && isRelative
    ? new URL(`${pdfDownloadDomain.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`)
    : new URL(url, baseUrl);

  if (compileGroup) resolvedUrl.searchParams.set('compileGroup', compileGroup);
  if (clsiServerId) resolvedUrl.searchParams.set('clsiserverid', clsiServerId);
  return resolvedUrl;
}

async function getDownloadResponse(url, cookie, redirects = 0) {
  const parsed = validateRequestUrl(url);
  const requestCookie = cookieForUrl(parsed, cookie);
  const httpModule = parsed.protocol === 'http:' ? require('http') : require('https');
  const response = await new Promise((resolve, reject) => {
    const request = httpModule.get(parsed, {
      headers: requestCookie ? { Cookie: requestCookie } : {},
    }, resolve);
    request.on('error', reject);
  });

  if (REDIRECT_STATUSES.has(response.statusCode) && response.headers.location) {
    response.resume();
    if (redirects >= MAX_REDIRECTS) throw new Error('Download failed: too many redirects');
    return getDownloadResponse(new URL(response.headers.location, parsed), cookie, redirects + 1);
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.resume();
    throw new Error(`Download failed with status ${response.statusCode} at ${parsed.origin}${parsed.pathname}`);
  }

  return response;
}

async function downloadToFile({
  url,
  cookie,
  outputDir,
  fileName,
  baseUrl = process.env.OVERLEAF_URL || 'https://www.overleaf.com',
  pdfDownloadDomain,
  compileGroup,
  clsiServerId,
}) {
  const dir = outputDir || require('os').tmpdir();
  fs.mkdirSync(dir, { recursive: true });
  const targetPath = path.join(dir, 'overleaf_' + fileName);
  const response = await getDownloadResponse(buildOutputUrl({
    url,
    baseUrl,
    pdfDownloadDomain,
    compileGroup,
    clsiServerId,
  }), cookie);

  try {
    await pipeline(response, fs.createWriteStream(targetPath));
  } catch (error) {
    fs.rmSync(targetPath, { force: true });
    throw error;
  }

  return targetPath;
}

module.exports = { buildOutputUrl, downloadToFile, getDownloadResponse };
