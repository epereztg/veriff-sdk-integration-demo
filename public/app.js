// Acme Bank front end: Jane's journey, the integration-method menu and the live console.

const JS_SDK_URL = 'https://cdn.veriff.me/sdk/js/1.5/veriff.min.js';
const INCONTEXT_SDK_URL = 'https://cdn.veriff.me/incontext/js/v2.5.0/veriff.js';
const FINAL_STATUSES = ['approved', 'declined', 'resubmission_requested', 'expired', 'abandoned'];

const $ = (sel) => document.querySelector(sel);
const state = { config: null, productId: 'idv', methodId: 'api', sessionId: null, pollTimer: null };

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function init() {
  state.config = await fetch('/api/config').then((r) => r.json());
  const env = $('#env');
  env.textContent = state.config.mock ? 'Mock mode' : 'Veriff test integration';
  env.classList.add(state.config.mock ? 'is-mock' : 'is-live');

  renderSteps();
  renderMethods();
  renderScenarios();
  setupSignatureChecker();
  setupMobileSdks();
  document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => selectTool(b.dataset.tool)));
  selectStep('idv');
  streamConsole();
  resumeAfterRedirect();

  $('#vendorData').addEventListener('input', (e) => { $('#vendor-display').textContent = e.target.value || '—'; });
  $('#clear').addEventListener('click', () => { $('#log').innerHTML = ''; $('#log-empty').hidden = false; });
  $('#copy-code').addEventListener('click', copyCode);
  $('#load-media').addEventListener('click', loadMedia);
  $('#load-person').addEventListener('click', loadPerson);
  // The popup flow lands on /return.html, which tells us it's done before closing.
  window.addEventListener('message', (e) => {
    if (e.origin === location.origin && e.data?.type === 'veriff-flow-finished' && state.sessionId) {
      clientEvent('Flow finished · user returned via callback URL', { sessionId: state.sessionId });
      showResult('waiting', 'Submitted. Waiting for the decision…');
    }
  });
}

// ---------------------------------------------------------------------------
// Journey and method menu
// ---------------------------------------------------------------------------
function renderSteps() {
  const list = $('#steps');
  for (const p of [...state.config.products].sort((a, b) => a.step - b.step)) {
    const li = document.createElement('li');
    li.innerHTML = `
      <button type="button" class="step" data-id="${p.id}">
        <span class="step-num">${p.step}</span>
        <span class="step-text">
          <span class="step-moment">${p.moment}</span>
          <span class="step-name">${p.name}</span>
        </span>
        <span class="status-chip ${p.wired ? 'live-chip' : 'planned-chip'}">${p.wired ? 'Live' : 'Planned'}</span>
      </button>`;
    li.querySelector('button').addEventListener('click', () => selectStep(p.id));
    list.appendChild(li);
  }
}

function selectStep(id) {
  const p = state.config.products.find((x) => x.id === id);
  state.productId = id;
  document.querySelectorAll('.step').forEach((b) => b.setAttribute('aria-current', b.dataset.id === id ? 'step' : 'false'));
  showView('step-view');
  $('#step-eyebrow').textContent = `Step ${p.step} · ${p.moment}`;
  $('#step-title').textContent = p.name;
  $('#step-pitch').textContent = p.pitch;
  $('#step-docs').innerHTML = (p.docs || []).map((d) => `
    <a href="${d.url}" target="_blank" rel="noopener noreferrer">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1"/><path d="M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1"/></svg>
      ${escapeHtml(d.label)}<span class="visually-hidden"> (opens in a new tab)</span>
    </a>`).join('');
  $('#live-step').hidden = !p.wired;
  $('#planned-step').hidden = p.wired;
  if (!p.wired && p.requires) {
    $('#requires-summary').textContent = p.requires.summary;
    $('#requires-details').innerHTML = p.requires.details.map((d) => `<li>${escapeHtml(d)}</li>`).join('');
    $('#requires-env').textContent = p.apiKeyEnv;
  }
  if (p.wired) selectMethod(state.methodId);
}

// ---------------------------------------------------------------------------
// Session explorer: device data, photos (attempts → media) and person data
// ---------------------------------------------------------------------------
function openExplorer(sessionId) {
  $('#explorer-session').textContent = `Session ${sessionId.slice(0, 8)}…`;
  $('#media-out').innerHTML = '';
  $('#person-out').innerHTML = '';
  $('#device-note').textContent = '';
  $('#explorer').hidden = false;
}

// What this browser knows about itself, plus a simple demo fingerprint (SHA-256 of it).
// A real integration would use a fingerprinting provider here.
async function sendDeviceData(sessionId) {
  try {
    const info = {
      userAgent: navigator.userAgent,
      languages: [...(navigator.languages || [navigator.language])].filter(Boolean),
      timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
      screen: { width: screen.width, height: screen.height },
      type: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'mobile' : /iPad|Tablet/i.test(navigator.userAgent) ? 'tablet' : 'desktop',
    };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(info)));
    info.fingerprint = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const r = await fetch(`/api/sessions/${sessionId}/device-data`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(info),
    }).then((x) => x.json());
    if (state.sessionId === sessionId) {
      $('#device-note').textContent = r.status < 400
        ? 'Device data sent with the session (demo fingerprint "AcmeDemoFingerprint").'
        : `Device data not accepted: ${r.json?.message || `HTTP ${r.status}`}`;
    }
  } catch (err) {
    if (state.sessionId === sessionId) $('#device-note').textContent = `Device data not sent: ${err.message}`;
  }
}

async function loadMedia() {
  const sessionId = state.sessionId;
  if (!sessionId) return;
  const out = $('#media-out');
  out.innerHTML = '<p class="muted">Loading photos…</p>';
  const r = await fetch(`/api/sessions/${sessionId}/media`).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (state.sessionId !== sessionId) return;
  if (r.error) { out.innerHTML = `<p class="explorer-error">Couldn't load photos: ${escapeHtml(r.error)}</p>`; return; }
  if (!r.attempts?.length) { out.innerHTML = '<p class="muted">No attempts yet. Photos appear once Jane has gone through the flow.</p>'; return; }
  out.innerHTML = `<h3 class="explorer-title">Photos</h3>` + r.attempts.map((a, i) => `
    <div class="attempt">
      <p class="attempt-head"><b>Attempt ${r.attempts.length - i}</b> <code>${escapeHtml(a.attempt.id)}</code> <span class="status-chip planned-chip">${escapeHtml(a.attempt.status || '')}</span></p>
      ${a.error ? `<p class="explorer-error">${escapeHtml(a.error)}</p>` : ''}
      ${a.images.length ? `<div class="media-grid">${a.images.map((m) => m.mimetype === 'application/pdf'
        ? `<a class="media-file" href="/api/media/${encodeURIComponent(m.id)}" target="_blank" rel="noopener">${escapeHtml(m.name)} (PDF)</a>`
        : `<figure><img src="/api/media/${encodeURIComponent(m.id)}" alt="${escapeHtml(humanize(m.name) || 'Captured image')}" loading="lazy"><figcaption>${escapeHtml(humanize(m.name))}</figcaption></figure>`).join('')}</div>`
        : '<p class="muted">No images in this attempt.</p>'}
      ${a.videos.length ? `<p class="muted">${a.videos.length} video${a.videos.length > 1 ? 's' : ''} also recorded (${a.videos.map((v) => escapeHtml(v.name)).join(', ')}).</p>` : ''}
    </div>`).join('');
}

async function loadPerson() {
  const sessionId = state.sessionId;
  if (!sessionId) return;
  const out = $('#person-out');
  out.innerHTML = '<p class="muted">Loading person data…</p>';
  const r = await fetch(`/api/sessions/${sessionId}/person`).then((x) => x.json()).catch((e) => ({ json: { message: e.message }, status: 0 }));
  if (state.sessionId !== sessionId) return;
  const p = r.json?.person;
  if (!p) {
    out.innerHTML = `<p class="explorer-error">Person data not available: ${escapeHtml(r.json?.message || `HTTP ${r.status}`)}. It exists only after the session is submitted.</p>`;
    return;
  }
  const rows = [['Name', [p.firstName, p.lastName].filter(Boolean).join(' ')], ['Date of birth', p.dateOfBirth], ['Gender', p.gender],
    ['Nationality', p.nationality], ['ID code', p.idCode], ['Place of birth', p.placeOfBirth]]
    .filter(([, v]) => v !== null && v !== undefined && v !== '');
  const matches = p.pepSanctionMatches || [];
  out.innerHTML = `
    <h3 class="explorer-title">Person data <small>GET /v1/sessions/{id}/person</small></h3>
    <dl class="explorer-dl">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>
    <p class="muted">PEP & sanctions matches: ${matches.length ? `${matches.length} result${matches.length > 1 ? 's' : ''}` : 'none returned (needs AML screening enabled on the integration)'}.</p>`;
}

// ---------------------------------------------------------------------------
// Developer tools (shared by every product)
// ---------------------------------------------------------------------------
function showView(viewId) {
  for (const id of ['step-view', 'tool-signature', 'tool-mobile', 'tool-scenarios']) $(`#${id}`).hidden = id !== viewId;
  $('#stage').scrollTo?.(0, 0);
}

function selectTool(tool) {
  document.querySelectorAll('.step').forEach((b) => b.setAttribute('aria-current', b.dataset.tool === tool ? 'page' : 'false'));
  showView(`tool-${tool}`);
}

// Mobile SDKs page: one tab per SDK (code in mobile-sdks.js)
function setupMobileSdks() {
  const sdks = window.MOBILE_SDKS || [];
  const tabs = $('#sdk-tabs');
  tabs.innerHTML = sdks.map((x) => `<button type="button" role="tab" id="sdk-tab-${x.id}" aria-controls="sdk-panel" data-sdk="${x.id}">${escapeHtml(x.label)}</button>`).join('');
  const show = (id) => {
    const sdk = sdks.find((x) => x.id === id);
    tabs.querySelectorAll('[role="tab"]').forEach((t) => {
      const on = t.dataset.sdk === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    $('#sdk-panel').setAttribute('aria-labelledby', `sdk-tab-${id}`);
    $('#sdk-facts').innerHTML = sdk.facts.map((f) => `<li>${escapeHtml(f)}</li>`).join('');
    $('#sdk-docs').href = sdk.docs;
    $('#sdk-code').textContent = sdk.code;
  };
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-sdk]'); if (b) show(b.dataset.sdk); });
  tabs.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const list = [...tabs.querySelectorAll('[role="tab"]')];
    const i = list.indexOf(document.activeElement);
    const next = list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
    next.focus(); show(next.dataset.sdk);
  });
  $('#sdk-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#sdk-code').textContent);
      $('#sdk-copy').textContent = 'Copied';
      setTimeout(() => { $('#sdk-copy').textContent = 'Copy'; }, 1500);
    } catch { /* clipboard not available */ }
  });
  if (sdks.length) show(sdks[0].id);
}

function setupSignatureChecker() {
  const select = $('#sig-integration');
  select.innerHTML = state.config.integrations.map((i) => `
    <option value="${i.id}" ${i.configured ? '' : 'disabled'}>${escapeHtml(i.label)}${i.configured ? '' : ` (set ${escapeHtml(i.env)} in .env)`}</option>`).join('');

  document.querySelectorAll('input[name="secret-source"]').forEach((r) => r.addEventListener('change', () => {
    const browser = r.value === 'browser' && r.checked;
    $('#sig-integration-field').hidden = browser;
    $('#sig-secret-field').hidden = !browser;
    $('#sig-result').hidden = true;
  }));
  $('#sig-check').addEventListener('click', checkSignature);
}

// Opens the checker pre-filled with a webhook the demo received.
function loadIntoChecker(webhook) {
  selectTool('signature');
  document.querySelector('input[name="secret-source"][value="server"]').click();
  $('#sig-body').value = webhook.raw;
  $('#sig-value').value = webhook.signature;
  if ([...$('#sig-integration').options].some((o) => o.value === webhook.integration && !o.disabled)) $('#sig-integration').value = webhook.integration;
  $('#sig-result').hidden = true;
  $('#sig-body').focus();
}

async function checkSignature() {
  const raw = $('#sig-body').value;
  const signature = $('#sig-value').value;
  const browser = document.querySelector('input[name="secret-source"]:checked').value === 'browser';
  let result;
  try {
    if (browser) {
      const secret = $('#sig-secret').value;
      if (!secret) return showSignatureResult({ error: 'Paste the shared secret first.' });
      result = await diagnoseInBrowser(raw, signature, secret);
    } else {
      const res = await fetch('/api/tools/verify-signature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw, signature, integration: $('#sig-integration').value }),
      });
      result = await res.json();
    }
  } catch (err) {
    result = { error: err.message };
  }
  showSignatureResult(result);
}

function showSignatureResult(r) {
  const box = $('#sig-result');
  if (r.error) {
    box.className = 'sig-result is-error';
    box.innerHTML = `<p><b>Can't check:</b> ${escapeHtml(r.error)}</p>`;
  } else {
    box.className = `sig-result ${r.valid ? 'is-valid' : 'is-error'}`;
    box.innerHTML = `
      <p class="sig-verdict">${r.valid ? 'Valid signature' : 'Signature doesn\'t match'}</p>
      ${r.expected ? `<dl><dt>Expected</dt><dd><code>${escapeHtml(r.expected)}</code></dd><dt>Received</dt><dd><code>${escapeHtml($('#sig-value').value.trim() || '—')}</code></dd></dl>` : ''}
      ${r.findings?.length ? `<ul>${r.findings.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : ''}`;
  }
  box.hidden = false;
}

// Same checks as the server, done locally with Web Crypto (the secret stays in this browser).
async function diagnoseInBrowser(raw, signature, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hmac = async (body) => [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const findings = [];
  const clean = signature.trim().toLowerCase();
  const expected = await hmac(raw);
  if (!/^[0-9a-f]{64}$/.test(clean)) findings.push(`The signature should be 64 hexadecimal characters (HMAC-SHA256, hex-encoded). This one has ${clean.length}.`);
  if (expected === clean) {
    if (clean !== signature) findings.push('It only matches after trimming spaces or lower-casing. Compare signatures case-insensitively and trim the header.');
    return { valid: true, expected, findings };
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
  let hit = null;
  for (const [body, why] of variants) {
    if (body !== raw && (await hmac(body)) === clean) { hit = why; break; }
  }
  findings.push(hit || 'No common mistake explains it. Most likely a different shared secret (each integration has its own), or the body was changed after it was signed.');
  return { valid: false, expected, findings };
}

function renderMethods() {
  const wrap = $('#methods');
  for (const m of state.config.methods) {
    const label = document.createElement('label');
    label.className = 'method';
    label.innerHTML = `
      <input type="radio" name="method" value="${m.id}">
      <span class="method-label">${m.label}</span>
      <span class="method-tagline">${m.tagline}</span>`;
    label.querySelector('input').addEventListener('change', () => selectMethod(m.id));
    wrap.appendChild(label);
  }
}

function selectMethod(id) {
  const m = state.config.methods.find((x) => x.id === id);
  state.methodId = id;
  document.querySelectorAll('input[name="method"]').forEach((r) => { r.checked = r.value === id; });
  $('#method-summary').textContent = m.summary;
  $('#method-note').hidden = !m.note;
  $('#method-note-text').textContent = m.note || '';
  $('#live-step').classList.toggle('is-embedded', id === 'sdk-embedded');
  $('#code').textContent = codeSample(id);
  clearInterval(state.pollTimer);
  state.sessionId = null;
  hideResult();
  renderAction(m);
}

// ---------------------------------------------------------------------------
// The customer-facing action for each method
// ---------------------------------------------------------------------------
function renderAction(method) {
  const area = $('#action-area');
  area.innerHTML = '';

  if (method.needsLive && state.config.mock) {
    $('#customer-hint').textContent = 'Needs a test integration';
    area.innerHTML = `
      <div class="notice">
        <b>Add your Veriff test integration to try this method.</b>
        The JavaScript SDK talks to Veriff directly from the browser, so mock mode can't stand in for it.
        Set <code>VERIFF_API_KEY</code> and <code>VERIFF_SHARED_SECRET</code> in <code>.env</code> and restart.
      </div>`;
    return;
  }

  if (method.id === 'api') {
    $('#customer-hint').textContent = state.config.mock ? 'Opens a mock flow' : 'Opens the Veriff flow in a new window';
    const btn = button('Verify my identity', startWithBackend);
    area.append(intro('Acme Bank needs to confirm it\'s really you before opening your account. It takes about a minute.'), btn);
    return;
  }

  // JavaScript SDK: Veriff renders its own form into #veriff-root
  const hints = { 'sdk-redirect': 'Leaves this page for Veriff', 'sdk-incontext': 'Opens in a modal', 'sdk-embedded': 'Renders inside this card' };
  $('#customer-hint').textContent = hints[method.id];
  const root = document.createElement('div');
  root.id = 'veriff-root';
  root.className = 'veriff-root';
  area.append(intro('Enter your name to start. Veriff\'s form below is rendered by the JavaScript SDK.'), root);
  if (method.id === 'sdk-embedded') {
    const embedded = document.createElement('div');
    embedded.id = 'veriff-embedded';
    embedded.className = 'veriff-embedded';
    embedded.hidden = true;
    area.append(embedded);
  }
  mountJsSdk(method.id).catch((err) => showResult('error', `Could not load the Veriff SDK: ${err.message}`));
}

async function startWithBackend() {
  hideResult();
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId: state.productId, vendorData: vendorData() }),
  });
  const json = await res.json();
  if (!res.ok) return showResult('error', json.error || 'Could not create the session');
  state.sessionId = json.verification.id;
  openExplorer(state.sessionId);
  sendDeviceData(state.sessionId);
  if ($('#lang').value) clientEvent(`Flow language forced: ${$('#lang').value}`, { url: withLang(json.verification.url) });
  window.open(withLang(json.verification.url), 'veriff', 'width=480,height=800');
  showResult('waiting', 'Verification in progress. The decision appears here and in the console.');
  watchDecision(state.sessionId);
}

async function mountJsSdk(methodId) {
  await loadScript(JS_SDK_URL);
  const useInContext = methodId === 'sdk-incontext' || methodId === 'sdk-embedded';
  if (useInContext) await loadScript(INCONTEXT_SDK_URL);

  const veriff = window.Veriff({
    host: state.config.sdk.host,
    apiKey: state.config.sdk.apiKey,
    parentId: 'veriff-root',
    onSession: (err, response) => {
      if (err) {
        clientEvent('JS SDK · onSession error', { error: String(err.message || err) });
        return showResult('error', 'Veriff could not create the session.');
      }
      const v = response.verification;
      state.sessionId = v.id;
      clientEvent('JS SDK · onSession', { id: v.id, status: v.status, url: v.url });
      openExplorer(v.id);
      const deviceSent = sendDeviceData(v.id);

      if (methodId === 'sdk-redirect') {
        sessionStorage.setItem('acme-pending-session', v.id);
        clientEvent('Redirecting to the Veriff flow', { url: withLang(v.url) });
        deviceSent.finally(() => { window.location.href = withLang(v.url); }); // send device data before leaving
        return;
      }

      const embedded = methodId === 'sdk-embedded';
      if (embedded) {
        $('#veriff-root').hidden = true;      // swap the start form for the flow
        $('#veriff-embedded').hidden = false;
      }
      window.veriffSDK.createVeriffFrame({
        url: withLang(v.url),
        ...(embedded && { embedded: true, embeddedOptions: { rootElementID: 'veriff-embedded' } }),
        onEvent: (msg) => {
          clientEvent(`InContext · ${msg}`, { sessionId: v.id });
          if (msg === 'SUBMITTED' || msg === 'FINISHED') showResult('waiting', 'Submitted. Waiting for the decision…');
          if (msg === 'CANCELED') showResult('neutral', 'Jane closed the verification before finishing.');
        },
      });
      showResult('waiting', embedded ? 'Verification in progress on this page.' : 'Verification in progress in the overlay.');
      watchDecision(v.id);
    },
  });
  veriff.setParams({ vendorData: vendorData() }); // pre-filled values hide their fields
  veriff.mount({ submitBtnText: 'Start verification', loadingText: 'Preparing…' });
}

// After a redirect, Veriff sends the user to the callback URL. If that's us, pick up where we left off.
function resumeAfterRedirect() {
  const pending = sessionStorage.getItem('acme-pending-session');
  if (!pending) return;
  sessionStorage.removeItem('acme-pending-session');
  state.sessionId = pending;
  selectMethod('sdk-redirect');
  openExplorer(pending);
  showResult('waiting', 'Welcome back. Checking the decision…');
  watchDecision(pending);
}

// ---------------------------------------------------------------------------
// Decision: webhooks when they can reach us, polling as the fallback
// ---------------------------------------------------------------------------
function watchDecision(sessionId) {
  clearInterval(state.pollTimer);
  const started = Date.now();
  state.pollTimer = setInterval(async () => {
    if (state.sessionId !== sessionId || Date.now() - started > 20 * 60 * 1000) return clearInterval(state.pollTimer);
    const json = await fetch(`/api/sessions/${sessionId}/decision?poll=1`).then((r) => r.json()).catch(() => null);
    const v = json?.verification;
    if (v && FINAL_STATUSES.includes(v.status)) handleDecision(v, 'polling');
  }, 4000);
}

function handleDecision(v, source) {
  if (v.id !== state.sessionId) return;
  clearInterval(state.pollTimer);
  showResult(v.status, v.reason);
  renderDecision(v, source);
  loadMedia();
  loadPerson();
}

// ---------------------------------------------------------------------------
// Decision summary: the fields a customer gets back, in plain words
// ---------------------------------------------------------------------------
const STATUS_LABEL = {
  approved: 'Approved', declined: 'Declined', resubmission_requested: 'Resubmission requested',
  expired: 'Expired', abandoned: 'Abandoned', review: 'In review',
};

function renderDecision(v, source) {
  const card = $('#decision-card');
  const status = $('#decision-status');
  status.textContent = STATUS_LABEL[v.status] || v.status;
  status.className = `decision-status is-${v.status}`;
  $('#decision-code').textContent = [v.code && `code ${v.code}`, v.reasonCode && `reason ${v.reasonCode}`].filter(Boolean).join(' · ');
  $('#decision-source').textContent = source === 'webhook' ? 'From the decision webhook' : 'From GET /decision';
  const reason = $('#decision-reason');
  reason.hidden = !v.reason;
  reason.textContent = v.reason ? `Reason: ${v.reason}` : '';

  const person = v.person || {};
  const doc = v.document || {};
  const fullName = [person.firstName, person.lastName].filter(Boolean).join(' ');
  const groups = [
    ['Person', [
      ['Name', fullName], ['Date of birth', person.dateOfBirth], ['Nationality', person.nationality],
      ['Gender', person.gender], ['ID number', person.idNumber], ['Place of birth', person.placeOfBirth],
    ]],
    ['Document', [
      ['Type', humanize(doc.type)], ['Number', doc.number], ['Issuing country', doc.country],
      ['Valid from', doc.validFrom], ['Valid until', doc.validUntil],
    ]],
    ['Session', [
      ['Session ID', v.id], ['vendorData', v.vendorData], ['Decided at', formatTime(v.decisionTime)],
      ['Risk labels', (v.riskLabels || []).map((r) => r.label || r).join(', ')],
    ]],
  ];

  $('#decision-groups').innerHTML = groups.map(([title, rows]) => {
    const filled = rows.filter(([, value]) => value !== undefined && value !== null && value !== '');
    const body = filled.length
      ? `<dl>${filled.map(([k, value]) => `<dt>${k}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl>`
      : `<p class="muted">Not returned for this session.</p>`;
    return `<div class="decision-group"><h3>${title}</h3>${body}</div>`;
  }).join('');

  $('#decision-json').textContent = JSON.stringify(v, null, 2);
  card.hidden = false;
}

function humanize(value) {
  return typeof value === 'string' ? value.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : value;
}

function formatTime(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

// ---------------------------------------------------------------------------
// Result banner
// ---------------------------------------------------------------------------
const RESULT_COPY = {
  approved: ['Identity verified', 'Welcome to Acme Bank, Jane. Your account is ready.'],
  declined: ['Verification declined', 'We couldn\'t verify this identity.'],
  resubmission_requested: ['Please try again', 'The photo wasn\'t clear enough. Retake it in good light.'],
  expired: ['Session expired', 'The verification wasn\'t completed in time.'],
  abandoned: ['Session abandoned', 'The verification was started but not finished.'],
  waiting: ['In progress', ''],
  neutral: ['Not finished', ''],
  error: ['Something went wrong', ''],
};

function showResult(status, detail) {
  const [title, fallback] = RESULT_COPY[status] || [status, ''];
  // Test integrations never decide by themselves: say where to set the decision.
  if (status === 'waiting' && !state.config.mock) {
    detail = `${detail || ''} Test integration: Veriff doesn't decide on its own. Open the session in the Veriff Customer Portal and set the decision once it's Submitted.`.trim();
  }
  const box = $('#result');
  box.className = `result result-${status}`;
  box.innerHTML = `<span class="result-dot" aria-hidden="true"></span><span><b>${escapeHtml(title)}</b><br>${escapeHtml(detail || fallback)}</span>`;
  box.hidden = false;
}

function hideResult() { $('#result').hidden = true; $('#decision-card').hidden = true; $('#explorer').hidden = true; }

// ---------------------------------------------------------------------------
// Error scenarios: deliberate mistakes, each answered with the fix
// ---------------------------------------------------------------------------
function renderScenarios() {
  $('#scenarios-hint').textContent = state.config.mock ? 'Mock responses' : 'Real calls to your test integration';
  const list = $('#scenario-list');
  for (const sc of state.config.scenarios) {
    const li = document.createElement('li');
    li.className = 'scenario';
    li.innerHTML = `
      <div class="scenario-text">
        <b>${escapeHtml(sc.title)}</b>
        <span>${escapeHtml(sc.shows)}</span>
      </div>
      <button type="button" class="btn btn-quiet btn-sm">Run</button>
      <div class="scenario-result" hidden></div>`;
    const btn = li.querySelector('button');
    const out = li.querySelector('.scenario-result');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Running…';
      try {
        const r = await fetch(`/api/scenarios/${sc.id}`, { method: 'POST' }).then((x) => x.json());
        const message = r.json?.message || r.json?.error || JSON.stringify(r.json);
        const failed = r.status >= 400;
        out.className = `scenario-result ${failed ? 'is-error' : 'is-ok'}`;
        out.innerHTML = `
          <p><code>${escapeHtml(r.status ?? '—')}</code> ${escapeHtml(message || '')}</p>
          <p class="scenario-fix"><b>What your integration should do:</b> ${escapeHtml(sc.fix)}</p>`;
      } catch (err) {
        out.className = 'scenario-result is-error';
        out.textContent = `Could not run the scenario: ${err.message}`;
      }
      out.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Run again';
    });
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// Developer console
// ---------------------------------------------------------------------------
function streamConsole() {
  const source = new EventSource('/events');
  source.onmessage = (msg) => {
    const e = JSON.parse(msg.data);
    addLogLine(e);
    if (e.kind === 'decision' && e.data.verification) handleDecision(e.data.verification, 'webhook');
  };
}

function addLogLine(e) {
  $('#log-empty').hidden = true;
  const li = document.createElement('li');
  li.className = `entry entry-${e.kind}`;
  const time = new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  li.innerHTML = `
    <details>
      <summary><span class="kind">${e.kind}</span><span class="entry-title">${escapeHtml(e.title)}</span><time>${time}</time></summary>
      ${e.curl || e.webhook ? `<div class="entry-actions">
        ${e.webhook ? '<button type="button" class="btn btn-console btn-xs js-check">Check signature</button>' : ''}
        ${e.curl ? `<button type="button" class="btn btn-console btn-xs js-curl">${escapeHtml(e.curlLabel || 'Copy as cURL')}</button>` : ''}
      </div>` : ''}
      <pre>${escapeHtml(JSON.stringify(e.data, null, 2))}</pre>
    </details>`;
  if (e.curl) {
    const btn = li.querySelector('.js-curl');
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(e.curl);
        const label = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = label; }, 1500);
      } catch { /* clipboard not available */ }
    });
  }
  if (e.webhook) li.querySelector('.js-check').addEventListener('click', () => loadIntoChecker(e.webhook));
  $('#log').prepend(li);
}

function clientEvent(title, data) {
  fetch('/api/client-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, data }) });
}

// ---------------------------------------------------------------------------
// Code samples shown next to each method
// ---------------------------------------------------------------------------
function codeSample(id) {
  if (id === 'api') return `// server.js: create the session with your API key
const res = await fetch(\`\${VERIFF_BASE_URL}/v1/sessions\`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-AUTH-CLIENT': VERIFF_API_KEY,
  },
  body: JSON.stringify({
    verification: {
      callback: 'https://acme.example/verified',
      vendorData: 'user-jane-doe-001',
    },
  }),
});
const { verification } = await res.json();

// browser: send Jane to verification.url
// (new window, redirect, or the InContext SDK).
// Optional: force the flow language, e.g. Spanish:
window.open(verification.url + '?lang=es');

// Decision arrives on your webhook, signed with
// X-HMAC-SIGNATURE = HMAC-SHA256(body, shared secret)`;

  const head = `<script src="${JS_SDK_URL}"></script>`;
  const incontextHead = `\n<script src="${INCONTEXT_SDK_URL}"></script>`;
  const onSession = {
    'sdk-redirect': `      // Full-page redirect to the Veriff flow
      // (add ?lang=es to force the flow language)
      window.location.href = response.verification.url;`,
    'sdk-incontext': `      // Open the flow in an overlay on this page
      // (add ?lang=es to the url to force the flow language)
      window.veriffSDK.createVeriffFrame({
        url: response.verification.url,
        onEvent: (msg) => {
          // STARTED | SUBMITTED | FINISHED | CANCELED | RELOAD_REQUEST
          console.log('Veriff:', msg);
        },
      });`,
    'sdk-embedded': `      // Render the flow inside #veriff-embedded (desktop web only;
      // on mobile the SDK falls back to the full-screen flow)
      window.veriffSDK.createVeriffFrame({
        url: response.verification.url,
        embedded: true,
        embeddedOptions: { rootElementID: 'veriff-embedded' },
        onEvent: (msg) => console.log('Veriff:', msg),
      });`,
  }[id];
  const container = id === 'sdk-embedded'
    ? `\n<!-- min 600×680 px, 800×800 optimal -->\n<div id="veriff-embedded" style="width: 800px; height: 800px"></div>`
    : '';

  return `${head}${id === 'sdk-redirect' ? '' : incontextHead}

<div id="veriff-root"></div>${container}

<script>
  const veriff = Veriff({
    host: VERIFF_BASE_URL,
    apiKey: VERIFF_API_KEY,
    parentId: 'veriff-root',
    onSession: (err, response) => {
      if (err) return console.error(err);
${onSession}
    },
  });

  // Pre-filled values hide their form fields
  veriff.setParams({ vendorData: 'user-jane-doe-001' });
  veriff.mount({ submitBtnText: 'Start verification' });
</script>`;
}

async function copyCode() {
  try {
    await navigator.clipboard.writeText($('#code').textContent);
    $('#copy-code').textContent = 'Copied';
    setTimeout(() => { $('#copy-code').textContent = 'Copy'; }, 1500);
  } catch { /* clipboard not available */ }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// The Veriff flow's language is set by adding ?lang=<code> to the session URL.
function withLang(url) {
  const lang = $('#lang').value;
  if (!lang) return url;
  const u = new URL(url);
  u.searchParams.set('lang', lang);
  return u.toString();
}

function vendorData() { return $('#vendorData').value.trim() || 'user-jane-doe-001'; }

function intro(text) {
  const p = document.createElement('p');
  p.className = 'intro';
  p.textContent = text;
  return p;
}

function button(text, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-primary';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

const loaded = {};
function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`failed to load ${src}`));
      document.head.appendChild(s);
    });
  }
  return loaded[src];
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

init();
