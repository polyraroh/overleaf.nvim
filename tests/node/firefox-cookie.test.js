'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  cleanupStaleSnapshots,
  parseProfilesIni,
  readCookieFromDatabase,
} = require('../../node/firefox-cookie');

let sqliteAvailable = true;
try {
  execFileSync('sqlite3', ['--version'], { stdio: 'ignore' });
} catch (error) {
  sqliteAvailable = false;
}

test('parses Firefox profile sections and ignores install metadata', () => {
  const profiles = parseProfilesIni(
    '[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\n' +
      '[Profile1]\nName=external\nIsRelative=0\nPath=/data/firefox/profile\n' +
      '[InstallABC]\nDefault=Profiles/ignored\n',
    '/home/test/.mozilla/firefox'
  );

  assert.deepEqual(profiles, [
    {
      browser: 'Firefox',
      dir: '/home/test/.mozilla/firefox/Profiles/abc.default-release',
      name: 'default-release',
    },
    {
      browser: 'Firefox',
      dir: '/data/firefox/profile',
      name: 'external',
    },
  ]);
});

test('removes orphaned snapshots but preserves active and recent directories', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'overleaf-firefox-cleanup-test-'));
  const staleDir = path.join(tempRoot, 'overleaf-firefox-cookies-stale');
  const activeDir = path.join(tempRoot, 'overleaf-firefox-cookies-active');
  const oldLegacyDir = path.join(tempRoot, 'overleaf-firefox-cookies-legacy-old');
  const recentLegacyDir = path.join(tempRoot, 'overleaf-firefox-cookies-legacy-recent');
  const unrelatedDir = path.join(tempRoot, 'unrelated-temp-dir');

  try {
    for (const dir of [staleDir, activeDir, oldLegacyDir, recentLegacyDir, unrelatedDir]) {
      fs.mkdirSync(dir);
    }
    fs.writeFileSync(path.join(staleDir, '.owner-pid'), '2147483647\n');
    fs.writeFileSync(path.join(activeDir, '.owner-pid'), `${process.pid}\n`);
    const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
    fs.utimesSync(oldLegacyDir, oldTime, oldTime);

    cleanupStaleSnapshots(tempRoot);

    assert.equal(fs.existsSync(staleDir), false);
    assert.equal(fs.existsSync(activeDir), true);
    assert.equal(fs.existsSync(oldLegacyDir), false);
    assert.equal(fs.existsSync(recentLegacyDir), true);
    assert.equal(fs.existsSync(unrelatedDir), true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('reads only a current cookie belonging to the configured Overleaf host', { skip: !sqliteAvailable }, () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overleaf-firefox-test-'));
  const cookiesDb = path.join(tempDir, 'cookies.sqlite');

  try {
    execFileSync('sqlite3', [cookiesDb, [
      'CREATE TABLE moz_cookies (name TEXT, value TEXT, host TEXT, expiry INTEGER, lastAccessed INTEGER);',
      "INSERT INTO moz_cookies VALUES ('overleaf_session2', 's%3Aactive', '.overleaf.com', 0, 3);",
      "INSERT INTO moz_cookies VALUES ('overleaf_session2', 's%3Alookalike', '.notoverleaf.com', 0, 9);",
      "INSERT INTO moz_cookies VALUES ('overleaf_session2', 's%3Aexpired', '.overleaf.com', 1, 10);",
    ].join(' ')]);

    assert.equal(
      readCookieFromDatabase(cookiesDb, 'www.overleaf.com'),
      'overleaf_session2=s%3Aactive'
    );
    assert.throws(
      () => readCookieFromDatabase(cookiesDb, 'example.org'),
      (error) => error.code === 'NO_COOKIE'
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
