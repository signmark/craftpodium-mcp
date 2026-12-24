import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  assertValidJobId, clipsCreateJob, clipsJobStatus, resolveClipsBaseUrl, validateYoutubeUrl,
} from '../dist/tools/clips.js';

function startMockClips() {
  const received = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    received.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.method === 'POST' && req.url === '/api/jobs/url') {
      res.writeHead(202, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ jobId: '12345678-1234-4123-8123-1234567890ab', status: 'queued' }));
    }
    if (req.method === 'GET' && req.url === '/api/jobs/12345678-1234-4123-8123-1234567890ab') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        jobId: '12345678-1234-4123-8123-1234567890ab',
        phase: 'ready',
        clips: [{ id: 'clip-1', startSec: 0, endSec: 30 }],
        outputs: [{ id: 'out-1', format: '9:16' }],
        error: null,
      }));
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    resolve({ baseUrl: `http://127.0.0.1:${addr.port}`, received, close: () => new Promise(r => server.close(r)) });
  }));
}

test('SSRF and input validation reject metadata IPs, non-YouTube URLs and path traversal', () => {
  assert.throws(() => resolveClipsBaseUrl('http://169.254.169.254/latest/meta-data/'), /allowlisted/);
  assert.throws(() => resolveClipsBaseUrl('http://clips.craftpodium.com'), /protocol/);
  assert.equal(resolveClipsBaseUrl('https://clips.craftpodium.com/'), 'https://clips.craftpodium.com');
  assert.equal(resolveClipsBaseUrl('http://127.0.0.1:18095'), 'http://127.0.0.1:18095');

  assert.throws(() => validateYoutubeUrl('http://169.254.169.254/latest/meta-data/'), /youtube\.com/);
  assert.throws(() => validateYoutubeUrl('https://evil.example/watch?v=dQw4w9WgXcQ'), /youtube\.com/);
  assert.equal(validateYoutubeUrl('https://youtu.be/dQw4w9WgXcQ?si=test'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(validateYoutubeUrl('https://m.youtube.com/shorts/dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  assert.throws(() => assertValidJobId('../etc/passwd'), /Invalid jobId/);
  assert.throws(() => assertValidJobId('abc%2fdef'), /Invalid jobId/);
});

test('clips_create_job and clips_job_status integrate with cp-clips contract', async () => {
  const mock = await startMockClips();
  try {
    const created = await clipsCreateJob({ youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ', clipCount: 3, language: 'en' }, mock.baseUrl);
    assert.equal(created.jobId, '12345678-1234-4123-8123-1234567890ab');
    assert.equal(created.status, 'queued');
    assert.equal(created.statusUrl, 'https://clips.craftpodium.com/api/jobs/12345678-1234-4123-8123-1234567890ab');

    const status = await clipsJobStatus({ jobId: created.jobId, token: 'tok-123' }, mock.baseUrl);
    assert.equal(status.phase, 'ready');
    assert.equal(status.clips.length, 1);
    assert.equal(status.outputs.length, 1);
    assert.equal(mock.received[1].headers['x-job-token'], 'tok-123');
    assert.equal(mock.received[1].headers.authorization, 'Bearer tok-123');
  } finally {
    await mock.close();
  }
});
