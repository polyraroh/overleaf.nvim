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
const SNAPSHOT_PREFIX = 'overleaf-firefox-cookies-';
const SNAPSHOT_OWNER_FILE = '.owner-pid';
const LEGACY_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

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

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

function cleanupStaleSnapshots(tempRoot = os.tmpdir()) {
  let entries;
  try {
    entries = fs.readdirSync(tempRoot, { withFileTypes: true });
  } catch (error) {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(SNAPSHOT_PREFIX)) continue;

    const snapshotDir = path.join(tempRoot, entry.name);
    try {
      const stat = fs.lstatSync(snapshotDir);
      if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) continue;

      const ownerPath = path.join(snapshotDir, SNAPSHOT_OWNER_FILE);
      let ownerPid;
      try {
        ownerPid = Number(fs.readFileSync(ownerPath, 'utf8').trim());
      } catch (error) {
        ownerPid = null;
      }

      const stale = ownerPid === null
        ? Date.now() - stat.mtimeMs > LEGACY_SNAPSHOT_MAX_AGE_MS
        : !isProcessAlive(ownerPid);
      if (stale) fs.rmSync(snapshotDir, { recursive: true, force: true });
    } catch (error) {
      // Best-effort cleanup must not prevent cookie extraction.
    }
  }
}

function createDatabaseSnapshot(cookiesDb) {
  cleanupStaleSnapshots();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), SNAPSHOT_PREFIX));
  fs.chmodSync(tempDir, 0o700);
  const snapshotDb = path.join(tempDir, 'cookies.sqlite');

  try {
    fs.writeFileSync(path.join(tempDir, SNAPSHOT_OWNER_FILE), `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
    fs.copyFileSync(cookiesDb, snapshotDb, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(snapshotDb, 0o600);

    const walPath = cookiesDb + '-wal';
    if (fs.existsSync(walPath)) {
      const snapshotWal = snapshotDb + '-wal';
      fs.copyFileSync(walPath, snapshotWal, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(snapshotWal, 0o600);
    }

    return { tempDir, snapshotDb };
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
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
  let snapshot;
  try {
    snapshot = createDatabaseSnapshot(cookiesDb);
    result = execFileSync('sqlite3', ['-readonly', snapshot.snapshotDb, query], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw { code: 'SQLITE_REQUIRED', message: 'Firefox cookie extraction requires the sqlite3 command-line tool' };
    }
    throw {
      code: 'COOKIE_READ_FAILED',
      message: 'Could not snapshot the Firefox cookie database. Close Firefox and retry.',
    };
  } finally {
    if (snapshot) fs.rmSync(snapshot.tempDir, { recursive: true, force: true });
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

module.exports = {
  cleanupStaleSnapshots,
  getOverleafCookie,
  listProfiles,
  parseProfilesIni,
  readCookieFromDatabase,
};
