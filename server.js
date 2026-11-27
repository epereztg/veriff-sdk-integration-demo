// Veriff integration demo: "Jane at Acme Bank"
// Zero-dependency Node server (Node 18+): session creation, decision polling,
// signed webhook receiver and a live developer console over Server-Sent Events.
// Runs in MOCK mode when no VERIFF_API_KEY is set, so the demo works offline.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PRODUCTS, METHODS } = require('./products');

loadEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
// Self-serve accounts: https://api-saas.veriff.com. Copy yours from the integration page.
const VERIFF_BASE_URL = (process.env.VERIFF_BASE_URL || 'https://api-saas.veriff.com').replace(/\/$/, '');
const API_KEY = process.env.VERIFF_API_KEY || '';
const SHARED_SECRET = process.env.VERIFF_SHARED_SECRET || 'mock-shared-secret';
const MOCK = !API_KEY;

// Veriff only accepts HTTPS return URLs. On localhost we leave the callback out,
// so Veriff falls back to the callback set on the integration.
const CALLBACK_URL = process.env.CALLBACK_URL || (PUBLIC_URL.startsWith('https://') ? `${PUBLIC_URL}/return.html` : null);

// ---------------------------------------------------------------------------
// Live console: every API call, webhook and SDK event is pushed to the browser.
// ---------------------------------------------------------------------------
const clients = new Set();
const history = [];

function log(kind, title, data = {}, extra = {}) {
  const event = { id: crypto.randomUUID(), at: new Date().toISOString(), kind, title, data, ...extra };
  history.push(event);
  if (history.length > 300) history.shift();
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(line);
  console.log(`[${kind}] ${title}`);
}

// ---------------------------------------------------------------------------
// Signatures: Veriff signs with HMAC-SHA256(payload, shared secret), hex.
// For POST the payload is the raw JSON body; for GET it is the session id.
// ---------------------------------------------------------------------------
function sign(payload, secret = SHARED_SECRET) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function signatureMatches(payload, received, secret = SHARED_SECRET) {
  if (!received || !/^[0-9a-f]+$/i.test(received)) return false;
  const expected = Buffer.from(sign(payload, secret), 'hex');
  const given = Buffer.from(String(received).toLowerCase(), 'hex');
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

// Each Veriff integration has its own shared secret. The main one, plus any
// product integration whose secret is set in .env (secretEnv in products.js).
function integrations() {
  const list = [{ id: 'main', label: 'Main integration (Identity Verification)', secret: SHARED_SECRET, configured: true }];
  for (const p of Object.values(PRODUCTS)) {
    if (p.id === 'idv') continue;
    const secret = process.env[p.secretEnv];
    list.push({ id: p.id, label: `${p.name} integration`, secret, configured: Boolean(secret), env: p.secretEnv });
  }
  return list;
}

// Which configured integration signed this body, if any.
function whoSigned(raw, signature) {
  return integrations().find((i) => i.configured && i.secret && signatureMatches(raw, signature, i.secret)) || null;
}

// Why a signature doesn't match: tries the usual mistakes against the same secret.
function diagnoseSignature(raw, signature, secret) {
  const findings = [];
  const given = String(signature || '');
  const clean = given.trim().toLowerCase();
  const matches = (body) => signatureMatches(body, clean, secret);

  if (!/^[0-9a-f]{64}$/.test(clean)) {
    findings.push(`The signature should be 64 hexadecimal characters (HMAC-SHA256, hex-encoded). This one has ${clean.length}.`);
  }
  if (matches(raw)) {
    if (clean !== given) findings.push('It only matches after trimming spaces or lower-casing. Compare signatures case-insensitively and trim the header.');
    return { valid: true, findings };
  }

  const variants = [
    [raw.replace(/\s+$/, ''), 'It matches the body without its trailing newline or spaces. Sign the body exactly as received.'],
    [`${raw}\n`, 'It matches the body with an extra newline at the end. Sign the body exactly as received.'],
  ];
  try {
    const parsed = JSON.parse(raw);
    variants.push(
      [JSON.stringify(parsed), 'It matches the compact JSON. Your code is signing a re-serialized body: sign the raw bytes as received, before parsing.'],
      [JSON.stringify(parsed, null, 2), 'It matches pretty-printed JSON (2 spaces). Sign the raw body, not a formatted copy.'],
      [JSON.stringify(parsed, null, 4), 'It matches pretty-printed JSON (4 spaces). Sign the raw body, not a formatted copy.'],
    );
  } catch {
    findings.push('The body isn\'t valid JSON. Make sure you pasted the whole raw body.');
  }
  const hit = variants.find(([body]) => body !== raw && matches(body));
  findings.push(hit ? hit[1] : 'No common mistake explains it. Most likely a different shared secret (each integration has its own), or the body was changed after it was signed.');
  return { valid: false, findings };
}

// ---------------------------------------------------------------------------
// "Copy as cURL": each request is also logged as a command the customer can
// run. Secrets stay as environment variables ($VERIFF_API_KEY,
// $VERIFF_SHARED_SECRET); they are never written into the console.
// ---------------------------------------------------------------------------
const shellQuote = (str) => `'${String(str).replace(/'/g, `'\\''`)}'`;

// Stops with a clear message if a variable isn't set in the terminal (works in zsh and bash).
const requireVar = (name) => `: "\${${name}:?Run first: export ${name}=<value from your .env>}"`;

function curlCreateSession(body) {
  return [
    `${requireVar('VERIFF_API_KEY')} &&`,
    `curl -X POST ${shellQuote(`${VERIFF_BASE_URL}/v1/sessions`)} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H "X-AUTH-CLIENT: $VERIFF_API_KEY" \\`,
    `  -d ${shellQuote(JSON.stringify(body))}`,
  ].join('\n');
}

function curlGetDecision(sessionId) {
  return [
    `${requireVar('VERIFF_API_KEY')} &&`,
    `${requireVar('VERIFF_SHARED_SECRET')} &&`,
    `SIG=$(printf '%s' ${shellQuote(sessionId)} | openssl dgst -sha256 -hmac "$VERIFF_SHARED_SECRET" | sed 's/^.* //') &&`,
    `curl ${shellQuote(`${VERIFF_BASE_URL}/v1/sessions/${sessionId}/decision`)} \\`,
    `  -H "X-AUTH-CLIENT: $VERIFF_API_KEY" \\`,
    `  -H "X-HMAC-SIGNATURE: $SIG"`,
  ].join('\n');
}

// Replays a received webhook against this demo's own receiver, signed the way Veriff signs it.
function curlReplayWebhook(raw) {
  return [
    `${requireVar('VERIFF_SHARED_SECRET')} &&`,
    `BODY=${shellQuote(raw)} &&`,
    `SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$VERIFF_SHARED_SECRET" | sed 's/^.* //') &&`,
    `curl -X POST ${shellQuote(`${PUBLIC_URL}/webhooks/veriff`)} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H "X-HMAC-SIGNATURE: $SIG" \\`,
    `  -d "$BODY"`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Veriff API calls
// ---------------------------------------------------------------------------
async function createSession({ productId, firstName, lastName, vendorData }) {
  const product = PRODUCTS[productId] || PRODUCTS.idv;
  const apiKey = process.env[product.apiKeyEnv] || API_KEY;
  const verification = { person: { firstName, lastName }, vendorData };
  if (CALLBACK_URL) verification.callback = CALLBACK_URL;
  const body = { verification };

  log('request', `POST /v1/sessions · ${product.name}`, { body }, { curl: curlCreateSession(body) });

  if (MOCK) {
    const id = crypto.randomUUID();
    const response = {
      status: 'success',
      verification: { id, url: `${PUBLIC_URL}/mock-flow.html?session=${id}`, vendorData, status: 'created' },
    };
    log('response', '201 Created (mock)', response);
    return response;
  }

  const res = await fetch(`${VERIFF_BASE_URL}/v1/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AUTH-CLIENT': apiKey },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  log(res.ok ? 'response' : 'error', `${res.status} from /v1/sessions`, json);
  if (!res.ok) throw new Error(json.message || `Veriff returned ${res.status}`);
  return json;
}

// Polling fallback for when webhooks can't reach us (e.g. on localhost).
// Polls are logged only when the decision changes, to keep the console readable.
const lastPolled = new Map();

async function getDecision(sessionId, { poll = false } = {}) {
  let json;
  let status = 200;
  if (MOCK) {
    json = { status: 'success', verification: mockDecisions.get(sessionId) || null };
  } else {
    const res = await fetch(`${VERIFF_BASE_URL}/v1/sessions/${sessionId}/decision`, {
      headers: { 'X-AUTH-CLIENT': API_KEY, 'X-HMAC-SIGNATURE': sign(sessionId) },
    });
    status = res.status;
    json = await res.json().catch(() => ({}));
  }

  const decision = json.verification?.status || null;
  const changed = lastPolled.get(sessionId) !== decision;
  lastPolled.set(sessionId, decision);
  if (!poll || changed || status >= 400) {
    log('request', `GET /v1/sessions/${sessionId.slice(0, 8)}…/decision${poll ? ' (polling)' : ''}`, { signedPayload: 'sessionId' }, { curl: curlGetDecision(sessionId) });
    log(status >= 400 ? 'error' : 'response', `${status} · decision: ${decision ?? 'none yet'}${MOCK ? ' (mock)' : ''}`, json);
  }
  return json;
}


// ---------------------------------------------------------------------------
// Error scenarios: each one makes a deliberately wrong call so the console
// shows the error and the fix. Live mode calls your real test integration.
// ---------------------------------------------------------------------------
const SCENARIOS = [
  { id: 'wrong-key', title: 'Wrong API key', shows: 'Creates a session with an API key that doesn\'t exist.',
    fix: 'Check X-AUTH-CLIENT holds the API key of the right integration (test vs live) and that you call that integration\'s API URL.' },
  { id: 'http-callback', title: 'HTTP callback URL', shows: 'Creates a session whose callback is http:// instead of https://.',
    fix: 'Callback URLs must be HTTPS. Use a public HTTPS page, or leave callback out to use the one set on the integration.' },
  { id: 'bad-signature', title: 'Bad signature on GET', shows: 'Creates a session, then asks for its decision with a wrong X-HMAC-SIGNATURE.',
    fix: 'Sign GET requests with HMAC-SHA256 of the session id and your shared secret, hex-encoded.' },
  { id: 'unknown-session', title: 'Unknown session ID', shows: 'Asks for the decision of a session ID that was never created.',
    fix: 'Store the session id returned by POST /v1/sessions and use it as-is. Handle "not found" without retrying forever.' },
  { id: 'fake-webhook', title: 'Fake webhook', shows: 'Sends this demo\'s receiver a decision webhook with a forged signature.',
    fix: 'Verify X-HMAC-SIGNATURE on every webhook before trusting it. Reject with 401 and ignore the body.' },
];

// One call to Veriff, logged with its cURL. headers: literal values; curlHeaders: what the cURL shows.
async function veriffCall({ method, path: apiPath, headers = {}, curlHeaders = headers, body, mock, signOver, signBody, quiet }) {
  const url = `${VERIFF_BASE_URL}${apiPath}`;
  const raw = body ? JSON.stringify(body) : undefined;
  // signOver: sign this id (GET endpoints); signBody: sign the raw JSON body (POST endpoints)
  const payloadToSign = signBody ? raw : signOver;
  let sigLine = null;
  if (payloadToSign !== undefined) {
    headers = { 'X-AUTH-CLIENT': API_KEY, ...headers, 'X-HMAC-SIGNATURE': sign(payloadToSign) };
    curlHeaders = { 'X-AUTH-CLIENT': '$VERIFF_API_KEY', ...curlHeaders, 'X-HMAC-SIGNATURE': '$SIG' };
    sigLine = `SIG=$(printf '%s' ${shellQuote(payloadToSign)} | openssl dgst -sha256 -hmac "$VERIFF_SHARED_SECRET" | sed 's/^.* //') &&`;
  }
  const curl = [
    `curl -X ${method} ${shellQuote(url)}`,
    ...Object.entries({ ...(raw ? { 'Content-Type': 'application/json' } : {}), ...curlHeaders })
      .map(([k, v]) => `  -H ${String(v).startsWith('$') ? `"${k}: ${v}"` : shellQuote(`${k}: ${v}`)}`),
    ...(raw ? [`  -d ${shellQuote(raw)}`] : []),
  ].join(' \\\n');
  const needsVars = Object.values(curlHeaders).filter((v) => String(v).startsWith('$') && v !== '$SIG').map((v) => v.slice(1));
  if (sigLine) needsVars.push('VERIFF_SHARED_SECRET');
  const curlFull = [...needsVars.map((n) => `${requireVar(n)} &&`), ...(sigLine ? [sigLine] : []), curl].join('\n');
  if (!quiet) log('request', `${method} ${apiPath}`, body ? { body } : {}, { curl: curlFull });

  let status; let json;
  if (MOCK) {
    ({ status, json } = mock);
  } else {
    const res = await fetch(url, { method, headers: { ...(raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw });
    status = res.status;
    json = await res.json().catch(() => ({}));
  }
  if (!quiet) log(status >= 400 ? 'error' : 'response', `${status}${MOCK ? ' (mock)' : ''} from ${method} ${apiPath}`, json);
  return { status, json };
}

// ---------------------------------------------------------------------------
// Session explorer: photos (attempts → media), person data, device data
// ---------------------------------------------------------------------------
const MOCK_MEDIA = ['document-front', 'document-back', 'face'];

// List attempts (to get their IDs), then each attempt's media metadata.
async function sessionMedia(sessionId) {
  const attempts = await veriffCall({
    method: 'GET', path: `/v1/sessions/${sessionId}/attempts`, signOver: sessionId,
    mock: { status: 200, json: { status: 'success', verifications: [{ id: `mock-attempt-${sessionId.slice(0, 8)}`, status: 'submitted', createdTime: new Date().toISOString() }] } },
  });
  if (attempts.status >= 400) return { status: attempts.status, error: attempts.json?.message || 'Could not list attempts' };

  const out = [];
  for (const attempt of attempts.json.verifications || []) {
    const media = await veriffCall({
      method: 'GET', path: `/v1/attempts/${attempt.id}/media`, signOver: attempt.id,
      mock: { status: 200, json: { status: 'success', videos: [], images: MOCK_MEDIA.map((name) => ({ id: `mock-${name}`, name, context: name, size: 0, mimetype: 'image/svg+xml', sessionId })) } },
    });
    out.push({
      attempt: { id: attempt.id, status: attempt.status, createdTime: attempt.createdTime },
      images: (media.json?.images || []).map(({ id, name, context, mimetype, size }) => ({ id, name: name || context, mimetype, size })),
      videos: (media.json?.videos || []).map(({ id, name, context, mimetype, size, duration }) => ({ id, name: name || context, mimetype, size, duration })),
      error: media.status >= 400 ? media.json?.message || `HTTP ${media.status}` : null,
    });
  }
  return { status: 200, attempts: out };
}

// Download one media file, signed over its id. Streamed to the browser so the API key stays on the server.
const mediaLogged = new Set();
async function downloadMedia(mediaId, res) {
  if (!mediaLogged.has(mediaId)) {
    mediaLogged.add(mediaId);
    const curl = [`${requireVar('VERIFF_API_KEY')} &&`, `${requireVar('VERIFF_SHARED_SECRET')} &&`,
      `SIG=$(printf '%s' ${shellQuote(mediaId)} | openssl dgst -sha256 -hmac "$VERIFF_SHARED_SECRET" | sed 's/^.* //') &&`,
      `curl ${shellQuote(`${VERIFF_BASE_URL}/v1/media/${mediaId}`)} \\`, `  -H "X-AUTH-CLIENT: $VERIFF_API_KEY" \\`, `  -H "X-HMAC-SIGNATURE: $SIG" \\`, `  -o media-file`].join('\n');
    log('request', `GET /v1/media/${mediaId.slice(0, 8)}…`, { signedPayload: 'mediaId' }, { curl });
  }
  if (MOCK) {
    const label = mediaId.replace('mock-', '');
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=600' });
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220"><rect width="320" height="220" rx="12" fill="#eef0f3"/><text x="160" y="104" font-family="sans-serif" font-size="18" text-anchor="middle" fill="#5f6675">${label}</text><text x="160" y="132" font-family="sans-serif" font-size="13" text-anchor="middle" fill="#8a91a0">mock image</text></svg>`);
  }
  const upstream = await fetch(`${VERIFF_BASE_URL}/v1/media/${mediaId}`, {
    headers: { 'X-AUTH-CLIENT': API_KEY, 'X-HMAC-SIGNATURE': sign(mediaId) },
  });
  if (!upstream.ok) {
    log('error', `${upstream.status} from GET /v1/media/${mediaId.slice(0, 8)}…`, await upstream.json().catch(() => ({})));
    res.writeHead(upstream.status); return res.end();
  }
  res.writeHead(200, { 'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'private, max-age=600' });
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

async function personData(sessionId) {
  return veriffCall({
    method: 'GET', path: `/v1/sessions/${sessionId}/person`, signOver: sessionId,
    mock: { status: 200, json: { status: 'success', person: { id: crypto.randomUUID(), firstName: 'JANE', lastName: 'DOE', idCode: null, dateOfBirth: '1990-04-12', gender: 'F', nationality: 'ES', placeOfBirth: null, citizenships: [], pepSanctionMatches: [] } } },
  });
}

// Device data must be sent while the session is created/started. Normally it comes
// from a fingerprinting provider; this demo sends what the browser knows itself.
function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip.includes(':') ? { addressV6: ip } : { addressV4: ip || '127.0.0.1' };
}

async function submitDeviceData(sessionId, device, req) {
  const body = {
    providerName: 'AcmeDemoFingerprint',
    network: { ip: clientIp(req) },
    device: {
      fingerprint: String(device.fingerprint || '').slice(0, 255),
      type: ['desktop', 'mobile', 'tablet', 'other'].includes(device.type) ? device.type : 'other',
      browser: {
        languages: (device.languages || []).slice(0, 10),
        userAgent: String(device.userAgent || '').slice(0, 255),
        timezoneOffsetMinutes: Number.isInteger(device.timezoneOffsetMinutes) ? device.timezoneOffsetMinutes : 0,
      },
      screen: { heightPixels: device.screen?.height || 1, widthPixels: device.screen?.width || 1 },
    },
  };
  return veriffCall({
    method: 'POST', path: `/v1/sessions/${sessionId}/collected-data`, body, signBody: true,
    mock: { status: 200, json: { status: 'success', sessionId, attemptId: `mock-attempt-${sessionId.slice(0, 8)}` } },
  });
}

const mockFail = (status, message) => ({ status, json: { status: 'fail', message: `(mock) ${message}` } });

async function runScenario(id) {
  const person = { firstName: 'Jane', lastName: 'Doe' };
  switch (id) {
    case 'wrong-key':
      return veriffCall({ method: 'POST', path: '/v1/sessions', headers: { 'X-AUTH-CLIENT': 'invalid-demo-api-key' },
        body: { verification: { person, vendorData: 'user-jane-doe-001' } }, mock: mockFail(401, 'API key not recognised') });

    case 'http-callback':
      return veriffCall({ method: 'POST', path: '/v1/sessions', headers: { 'X-AUTH-CLIENT': API_KEY }, curlHeaders: { 'X-AUTH-CLIENT': '$VERIFF_API_KEY' },
        body: { verification: { callback: 'http://acme.example/verified', person, vendorData: 'user-jane-doe-001' } },
        mock: mockFail(400, 'Only HTTPS return URLs are allowed.') });

    case 'bad-signature': {
      const created = await veriffCall({ method: 'POST', path: '/v1/sessions', headers: { 'X-AUTH-CLIENT': API_KEY }, curlHeaders: { 'X-AUTH-CLIENT': '$VERIFF_API_KEY' },
        body: { verification: { person, vendorData: 'user-jane-doe-001' } },
        mock: { status: 201, json: { status: 'success', verification: { id: crypto.randomUUID(), status: 'created' } } } });
      const id = created.json?.verification?.id;
      if (!id) return created;
      const bad = '0'.repeat(64);
      return veriffCall({ method: 'GET', path: `/v1/sessions/${id}/decision`,
        headers: { 'X-AUTH-CLIENT': API_KEY, 'X-HMAC-SIGNATURE': bad }, curlHeaders: { 'X-AUTH-CLIENT': '$VERIFF_API_KEY', 'X-HMAC-SIGNATURE': bad },
        mock: mockFail(401, 'Signature does not match') });
    }

    case 'unknown-session': {
      const id = crypto.randomUUID();
      return veriffCall({ method: 'GET', path: `/v1/sessions/${id}/decision`,
        headers: { 'X-AUTH-CLIENT': API_KEY, 'X-HMAC-SIGNATURE': sign(id) }, curlHeaders: { 'X-AUTH-CLIENT': '$VERIFF_API_KEY', 'X-HMAC-SIGNATURE': sign(id) },
        mock: mockFail(404, 'Session not found') });
    }

    case 'fake-webhook': {
      const raw = JSON.stringify({ status: 'success', verification: { id: crypto.randomUUID(), status: 'approved', code: 9001, vendorData: 'user-jane-doe-001' } });
      const forged = 'f'.repeat(64);
      log('request', 'POST /webhooks/veriff · forged signature', { body: JSON.parse(raw) }, {
        curl: `curl -X POST ${shellQuote(`${PUBLIC_URL}/webhooks/veriff`)} \\\n  -H 'Content-Type: application/json' \\\n  -H ${shellQuote(`X-HMAC-SIGNATURE: ${forged}`)} \\\n  -d ${shellQuote(raw)}`,
      });
      const res = await fetch(`http://localhost:${PORT}/webhooks/veriff`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HMAC-SIGNATURE': forged }, body: raw,
      });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    }

    default:
      throw new Error(`unknown scenario ${id}`);
  }
}

// ---------------------------------------------------------------------------
// Mock flow: plays the webhooks Veriff would send, signed with the shared
// secret and posted to our own receiver, so signature checks run for real.
// ---------------------------------------------------------------------------
const mockDecisions = new Map();

async function playMockFlow(sessionId, outcome, vendorData) {
  const post = async (payload) => {
    const raw = JSON.stringify(payload);
    await fetch(`http://localhost:${PORT}/webhooks/veriff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HMAC-SIGNATURE': sign(raw), 'X-AUTH-CLIENT': 'mock' },
      body: raw,
    });
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  await post({ id: sessionId, attemptId: crypto.randomUUID(), feature: 'selfid', code: 7001, action: 'started', vendorData });
  await wait(1200);
  await post({ id: sessionId, attemptId: crypto.randomUUID(), feature: 'selfid', code: 7002, action: 'submitted', vendorData });
  await wait(1800);

  const codes = { approved: 9001, declined: 9102, resubmission_requested: 9103 };
  const verification = {
    id: sessionId,
    code: codes[outcome] || 9001,
    status: outcome,
    vendorData,
    reason: outcome === 'declined' ? 'Document appears tampered (mock)' : null,
    person: { firstName: 'JANE', lastName: 'DOE', dateOfBirth: '1990-04-12', nationality: 'ES', gender: 'F', idNumber: null },
    document: { type: 'PASSPORT', number: 'PAA123456', country: 'ES', validFrom: '2021-03-01', validUntil: '2031-02-28' },
    decisionTime: new Date().toISOString(),
  };
  mockDecisions.set(sessionId, verification);
  await post({ status: 'success', verification });
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  try {
    // Live console stream
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      for (const e of history) res.write(`data: ${JSON.stringify(e)}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/config') {
      return sendJson(res, 200, {
        mock: MOCK,
        products: Object.values(PRODUCTS),
        methods: METHODS,
        callbackUrl: CALLBACK_URL,
        // The JavaScript SDK creates sessions from the browser with the
        // integration's API key (by Veriff's design). The shared secret never leaves the server.
        sdk: MOCK ? null : { apiKey: API_KEY, host: VERIFF_BASE_URL },
        scenarios: SCENARIOS,
        integrations: integrations().map(({ id, label, configured, env }) => ({ id, label, configured, env })),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      const input = JSON.parse((await readBody(req)) || '{}');
      const session = await createSession({
        productId: input.productId || 'idv',
        firstName: input.firstName || 'Jane',
        lastName: input.lastName || 'Doe',
        vendorData: input.vendorData || 'user-jane-doe-001',
      });
      return sendJson(res, 201, session);
    }

    const decisionMatch = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]{36})\/decision$/i);
    if (req.method === 'GET' && decisionMatch) {
      return sendJson(res, 200, await getDecision(decisionMatch[1], { poll: url.searchParams.has('poll') }));
    }

    // Webhook signature checker, using this demo's own secrets. It answers valid
    // or not, plus hints, but never returns the expected signature: that would
    // let anyone forge webhooks this demo accepts.
    if (req.method === 'POST' && url.pathname === '/api/tools/verify-signature') {
      const input = JSON.parse((await readBody(req)) || '{}');
      const integration = integrations().find((i) => i.id === (input.integration || 'main'));
      if (!integration || !integration.configured || !integration.secret) {
        return sendJson(res, 400, { error: `No shared secret configured for that integration${integration?.env ? ` (set ${integration.env} in .env)` : ''}.` });
      }
      const result = diagnoseSignature(String(input.raw || ''), String(input.signature || ''), integration.secret);
      log('sdk', `Signature check · ${result.valid ? 'valid' : 'invalid'} · ${integration.label}`, { findings: result.findings });
      return sendJson(res, 200, result);
    }

    const scenarioMatch = url.pathname.match(/^\/api\/scenarios\/([a-z-]+)$/);
    if (req.method === 'POST' && scenarioMatch) {
      const scenario = SCENARIOS.find((x) => x.id === scenarioMatch[1]);
      if (!scenario) return sendJson(res, 404, { error: 'unknown scenario' });
      log('sdk', `Error scenario · ${scenario.title}`, { shows: scenario.shows });
      const result = await runScenario(scenario.id);
      return sendJson(res, 200, { ...result, mock: MOCK });
    }

    const explorer = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]{36})\/(media|person|device-data)$/i);
    if (explorer) {
      const [, sessionId, what] = explorer;
      if (what === 'media' && req.method === 'GET') {
        const r = await sessionMedia(sessionId);
        return sendJson(res, r.status >= 400 ? r.status : 200, r);
      }
      if (what === 'person' && req.method === 'GET') {
        const r = await personData(sessionId);
        return sendJson(res, 200, r);
      }
      if (what === 'device-data' && req.method === 'POST') {
        const device = JSON.parse((await readBody(req, 20_000)) || '{}');
        const r = await submitDeviceData(sessionId, device, req);
        return sendJson(res, 200, r);
      }
    }

    const mediaMatch = url.pathname.match(/^\/api\/media\/([\w-]{1,64})$/);
    if (req.method === 'GET' && mediaMatch) {
      if (!MOCK && !/^[0-9a-f-]{36}$/i.test(mediaMatch[1])) return sendJson(res, 400, { error: 'bad media id' });
      return downloadMedia(mediaMatch[1], res);
    }

    // Front-end SDK events (onSession, InContext MESSAGES) shown in the console
    if (req.method === 'POST' && url.pathname === '/api/client-event') {
      const input = JSON.parse((await readBody(req, 50_000)) || '{}');
      log('sdk', String(input.title || 'SDK event').slice(0, 120), input.data || {});
      return sendJson(res, 204, {});
    }

    // Mock only: the stand-in hosted flow calls this to "finish" a verification
    if (req.method === 'POST' && url.pathname === '/api/mock/complete' && MOCK) {
      const input = JSON.parse((await readBody(req)) || '{}');
      playMockFlow(input.sessionId, input.outcome || 'approved', input.vendorData || 'user-jane-doe-001');
      return sendJson(res, 202, { ok: true });
    }

    // Webhook receiver (point both event and decision webhooks here)
    if (req.method === 'POST' && url.pathname === '/webhooks/veriff') {
      const raw = await readBody(req);
      const signature = req.headers['x-hmac-signature'] || '';
      const signer = whoSigned(raw, signature);
      const valid = Boolean(signer);
      let payload = {};
      try { payload = JSON.parse(raw); } catch { /* keep empty */ }

      if (!valid) {
        log('error', 'Webhook rejected: bad X-HMAC-SIGNATURE', { headers: { 'x-hmac-signature': signature || null } },
          { webhook: { raw, signature, integration: 'main' } });
        return sendJson(res, 401, { error: 'invalid signature' });
      }
      const isDecision = Boolean(payload.verification);
      const title = isDecision
        ? `Decision webhook · ${payload.verification.status} (${payload.verification.code})`
        : `Event webhook · ${payload.action} (${payload.code})`;
      log(isDecision ? 'decision' : 'event', title, payload, {
        curl: curlReplayWebhook(raw), curlLabel: 'Copy replay cURL',
        webhook: { raw, signature, integration: signer.id },
      });
      return sendJson(res, 200, { received: true });
    }

    // Static files
    const publicDir = path.join(__dirname, 'public');
    const file = url.pathname === '/' ? '/index.html' : url.pathname === '/readme' ? '/readme.html' : url.pathname;
    const full = path.join(publicDir, path.normalize(file));
    if (!full.startsWith(publicDir + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      return fs.createReadStream(full).pipe(res);
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    log('error', err.message, {});
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`\nAcme Bank × Veriff demo on ${PUBLIC_URL}  (${MOCK ? 'MOCK mode, no API key' : 'LIVE mode · ' + VERIFF_BASE_URL})`);
  if (!MOCK && !CALLBACK_URL) console.log('No HTTPS callback: Veriff will use the callback set on your integration.');
  console.log('');
});

// Minimal .env loader, so the demo needs no dependencies.
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
