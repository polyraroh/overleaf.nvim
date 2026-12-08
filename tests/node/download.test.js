'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { downloadToFile } = require('../../node/download');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('follows PDF redirects without forwarding cookies and saves the response body', async () => {
  let primaryCookie;
  let redirectedCookie = 'not-requested';
  const pdfBytes = '%PDF-1.7\nmock pdf bytes\n%%EOF';
  const external = http.createServer((request, response) => {
    redirectedCookie = request.headers.cookie;
    response.setHeader('Content-Type', 'application/pdf');
    response.end(pdfBytes);
  });
  await listen(external);

  const primary = http.createServer((request, response) => {
    primaryCookie = request.headers.cookie;
    response.writeHead(302, { Location: `http://127.0.0.1:${external.address().port}/compiled.pdf` });
    response.end();
  });
  await listen(primary);

  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overleaf-pdf-download-test-'));
  const previousBaseUrl = process.env.OVERLEAF_URL;
  process.env.OVERLEAF_URL = `http://127.0.0.1:${primary.address().port}`;
  try {
    const savedPath = await downloadToFile({
      url: '/compiled.pdf',
      cookie: 'private-test-cookie',
      fileName: 'project.pdf',
      outputDir,
    });

    assert.equal(primaryCookie, 'private-test-cookie');
    assert.equal(redirectedCookie, undefined);
    assert.equal(fs.readFileSync(savedPath, 'utf8'), pdfBytes);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.OVERLEAF_URL;
    else process.env.OVERLEAF_URL = previousBaseUrl;
    fs.rmSync(outputDir, { recursive: true, force: true });
    await Promise.all([close(primary), close(external)]);
  }
});

test('does not save an HTTP error response as a downloaded file', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(502);
    response.end('upstream error');
  });
  await listen(server);

  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overleaf-pdf-error-test-'));
  const previousBaseUrl = process.env.OVERLEAF_URL;
  process.env.OVERLEAF_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(
      downloadToFile({
        url: `${process.env.OVERLEAF_URL}/compiled.pdf`,
        cookie: 'private-test-cookie',
        fileName: 'project.pdf',
        outputDir,
      }),
      /Download failed with status 502 at http:\/\/127\.0\.0\.1:\d+\/compiled\.pdf/
    );
    assert.deepEqual(fs.readdirSync(outputDir), []);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.OVERLEAF_URL;
    else process.env.OVERLEAF_URL = previousBaseUrl;
    fs.rmSync(outputDir, { recursive: true, force: true });
    await close(server);
  }
});
