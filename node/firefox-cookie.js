'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const FIREFOX_ROOTS = [
  path.join(os.homedir(), '.mozilla', 'firefox'),
  path.join(os.homedir(), '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox'),
  path.join(os.homedir(), 'snap', 'firefox', 'common', '.mozilla', 'firefox'),
];

function parseProfilesIni(content, rootDir) {
  const sections = [];
  let section = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = { name: header[1], values: {} };
      sections.push(section);
      continue;
    }

    const separator = line.indexOf('=');
    if (section && separator > 0 && !line.startsWith('#')) {
      section.values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
  }

  return sections
    .filter((item) => /^Profile\d+$/i.test(item.name) && item.values.Path)
    .map((item) => {
      const relative = item.values.IsRelative !== '0';
      const profilePath = relative
        ? path.resolve(rootDir, item.values.Path)
        : path.resolve(item.values.Path);
      return {
        browser: 'Firefox',
        dir: profilePath,
        name: item.values.Name || item.name,
      };
    });
}

function listProfiles() {
  const profiles = [];
  const seen = new Set();

  for (const rootDir of FIREFOX_ROOTS) {
    const iniPath = path.join(rootDir, 'profiles.ini');
    if (!fs.existsSync(iniPath)) continue;

    let parsedProfiles;
    try {
      parsedProfiles = parseProfilesIni(fs.readFileSync(iniPath, 'utf8'), rootDir);
    } catch (error) {
      continue;
    }

    for (const profile of parsedProfiles) {
      if (seen.has(profile.dir) || !fs.existsSync(path.join(profile.dir, 'cookies.sqlite'))) continue;
      seen.add(profile.dir);
      profiles.push(profile);
    }
  }

  return profiles;
}

function getCookieDomains(hostname) {
  const host = hostname.toLowerCase();
  const domains = [host];
  if (host.startsWith('www.')) domains.push(host.slice(4));
  return [...new Set(domains)];
}

function readCookieFromDatabase(cookiesDb, hostname) {
  const domainConditions = getCookieDomains(hostname).flatMap((domain) => {
    const escaped = domain.replace(/'/g, "''");
    return [
      `host = '${escaped}'`,
      `host = '.${escaped}'`,
      `host LIKE '%.${escaped}'`,
    ];
  });
  const query = [
    'SELECT name || \'|\' || hex(value)',
    'FROM moz_cookies',
    `WHERE name = 'overleaf_session2' AND (${domainConditions.join(' OR ')})`,
    "AND (expiry = 0 OR expiry > CAST(strftime('%s', 'now') AS INTEGER))",
    'ORDER BY lastAccessed DESC LIMIT 1;',
  ].join(' ');

  let result;
  try {
    result = execFileSync('sqlite3', ['-readonly', cookiesDb, query], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw { code: 'SQLITE_REQUIRED', message: 'Firefox cookie extraction requires the sqlite3 command-line tool' };
    }
    throw { code: 'COOKIE_READ_FAILED', message: 'Could not read the Firefox cookie database' };
  }

  if (!result) {
    throw { code: 'NO_COOKIE', message: 'No active Overleaf session found in this Firefox profile. Log in to Overleaf in Firefox first.' };
  }

  const separator = result.indexOf('|');
  const name = result.slice(0, separator);
  const value = Buffer.from(result.slice(separator + 1), 'hex').toString('utf8');
  if (separator < 0 || !value) {
    throw { code: 'NO_COOKIE', message: 'Firefox returned an empty Overleaf session cookie' };
  }

  return `${name}=${value}`;
}

async function getOverleafCookie(profileDir) {
  const profile = listProfiles().find((item) => item.dir === path.resolve(profileDir || ''));
  if (!profile) {
    throw { code: 'NOT_FOUND', message: 'Firefox profile not found or has no cookie database' };
  }

  let hostname = 'www.overleaf.com';
  if (process.env.OVERLEAF_URL) {
    try {
      hostname = new URL(process.env.OVERLEAF_URL).hostname;
    } catch (error) {
      throw { code: 'INVALID_URL', message: 'OVERLEAF_URL is not a valid URL' };
    }
  }

  return readCookieFromDatabase(path.join(profile.dir, 'cookies.sqlite'), hostname);
}

module.exports = { getOverleafCookie, listProfiles, parseProfilesIni, readCookieFromDatabase };
