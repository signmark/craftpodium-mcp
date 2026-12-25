const ALLOWED_CLIPS_HOSTS = new Set(['127.0.0.1', 'localhost', 'clips.craftpodium.com']);
const ALLOWED_YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const JOB_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{6,20}$/;

export function resolveClipsBaseUrl(rawUrl = process.env.CP_CLIPS_URL): string {
  const candidate = (rawUrl ?? '').trim() || 'https://clips.craftpodium.com';
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Invalid CP_CLIPS_URL');
  }
  if (parsed.username || parsed.password) throw new Error('CP_CLIPS_URL must not contain credentials');
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_CLIPS_HOSTS.has(host)) throw new Error('CP_CLIPS_URL host is not allowlisted');
  const isLocal = host === '127.0.0.1' || host === 'localhost';
  if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
    throw new Error('CP_CLIPS_URL protocol is not allowed');
  }
  return parsed.origin;
}

export function validateYoutubeUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Invalid YouTube URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('YouTube URL must use http or https');
  }
  if (parsed.username || parsed.password) {
    throw new Error('YouTube URL must not contain credentials');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    throw new Error('Only youtube.com and youtu.be URLs are allowed');
  }
  let videoId: string | null = null;
  if (host === 'youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (parsed.pathname === '/watch') {
    videoId = parsed.searchParams.get('v');
  } else {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') {
      videoId = parts[1] ?? null;
    }
  }
  if (!videoId || !VIDEO_ID_RE.test(videoId)) {
    throw new Error('YouTube URL must point to a valid video');
  }
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function assertValidJobId(jobId: string): string {
  if (!JOB_ID_RE.test(jobId)) {
    throw new Error('Invalid jobId format');
  }
  return jobId;
}

const MAX_UPSTREAM_BYTES = 64 * 1024;

async function readBoundedText(response: Response, maxBytes = MAX_UPSTREAM_BYTES): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('Upstream Clips API response exceeds size limit');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks, total));
}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await readBoundedText(response);
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        const raw = JSON.parse(text);
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
      } catch {
        // Ignore non-JSON error bodies
      }
    }
    if (!response.ok) {
      const rawMsg = typeof parsed.error === 'string'
        ? parsed.error.replace(/<[^>]*>/g, '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 160)
        : '';
      const safeMsg = rawMsg && !/\bat\s+\S+\s*\(|Error:|stack|\/home\/|\/app\//i.test(rawMsg)
        ? rawMsg
        : 'Upstream request failed';
      throw new Error(`Clips API error (${response.status}): ${safeMsg}`);
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export interface ClipsCreateArgs {
  youtubeUrl: string;
  clipCount?: number;
  language?: 'en' | 'ru';
}

export async function clipsCreateJob(args: ClipsCreateArgs, baseUrl = resolveClipsBaseUrl()) {
  const canonicalUrl = validateYoutubeUrl(args.youtubeUrl);
  const body: Record<string, unknown> = { url: canonicalUrl };
  if (args.clipCount !== undefined) body.clipCount = args.clipCount;
  if (args.language !== undefined) body.language = args.language;
  const data = await fetchJson(`${baseUrl}/api/jobs/url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const jobId = typeof data.jobId === 'string' ? assertValidJobId(data.jobId) : '';
  if (!jobId) throw new Error('Clips API did not return a valid jobId');
  const publicBase = baseUrl.startsWith('http://127.0.0.1') || baseUrl.startsWith('http://localhost')
    ? 'https://clips.craftpodium.com'
    : baseUrl;
  return {
    jobId,
    token: typeof data.token === 'string' ? data.token : null,
    status: typeof data.status === 'string' ? data.status : 'queued',
    statusUrl: `${publicBase}/api/jobs/${jobId}`,
    webUrl: `${publicBase}/?job=${jobId}`,
  };
}

export interface ClipsStatusArgs {
  jobId: string;
  token?: string;
}

export async function clipsJobStatus(args: ClipsStatusArgs, baseUrl = resolveClipsBaseUrl()) {
  const jobId = assertValidJobId(args.jobId);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (args.token) {
    headers['x-job-token'] = args.token;
    headers.Authorization = `Bearer ${args.token}`;
  }
  const data = await fetchJson(`${baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    headers,
  });
  return {
    jobId: typeof data.jobId === 'string' ? data.jobId : jobId,
    phase: typeof data.phase === 'string' ? data.phase : 'unknown',
    progressMessage: typeof data.progressMessage === 'string' ? data.progressMessage : null,
    clips: Array.isArray(data.clips) ? data.clips : [],
    outputs: Array.isArray(data.outputs) ? data.outputs : [],
    error: typeof data.error === 'string' ? data.error : null,
  };
}
