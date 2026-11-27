# Veriff integration demo: "Jane at Acme Bank"

A sales-engineering demo that shows the Veriff product range as one customer
journey. **Acme Bank** is a fictional bank; **Jane** is one user who meets every
Veriff product at the moment a real business would need it. The screen is split:
the Acme Bank app on the left (what the prospect sees), a live developer console on
the right (every API call and webhook, as it happens).

![Acme Bank demo: Jane's journey, integration methods and the live developer console](docs/screenshot.png)

## Run it

```bash
npm start          # or: npm run dev  (restarts on file changes)
open http://localhost:3000
```

No dependencies to install (Node 18+). With no API key it runs in **MOCK mode**:
a stand-in for the hosted Veriff flow lets you pick approve / resubmission /
decline, and the server plays the webhooks Veriff would send, signed with the
shared secret, so signature checks run for real.

### Live mode (Veriff test integration)

1. `cp .env.example .env` and fill in `VERIFF_API_KEY`, `VERIFF_SHARED_SECRET`
   and `VERIFF_BASE_URL` from the integration page in Veriff Station
   (self-serve: `https://api-saas.veriff.com`; the legacy `stationapi` host is retired on 9 Dec 2026).
2. `npm start` and open `http://localhost:3000`.

**On localhost** Veriff can't reach your webhooks and won't accept an `http://`
callback. The demo handles both: it leaves the callback out (Veriff uses the one
set on your integration) and the UI polls `GET /v1/sessions/{id}/decision` until
there's a decision. In a test integration Veriff doesn't decide by itself: set
the decision on the session in the Veriff Customer Portal once it's *Submitted*.

**Deployed** (HTTPS `PUBLIC_URL`), the callback brings the user back to the demo
and signed webhooks arrive in the console. Point the decision and event webhook
URLs in Station to `$PUBLIC_URL/webhooks/veriff`.

## Integration methods (the menu on step 1)

| Method | Who creates the session | How Jane reaches the flow |
|---|---|---|
| Backend API | Your server, `POST /v1/sessions` | Session URL opened in a new window |
| JS SDK · Redirect | The JavaScript SDK, from the browser | `window.location.href = url` |
| JS SDK · InContext | The JavaScript SDK, from the browser | InContext SDK overlay (`createVeriffFrame`), `onEvent` messages |
| JS SDK · Embedded | The JavaScript SDK, from the browser | InContext SDK with `embedded: true`, rendered inside `#veriff-embedded` (min 600×680, 800×800 optimal) |

> **Web only.** The JS SDK, InContext and embedded mode are for web. Embedded mode
> only applies on desktop browsers: on mobile the SDK opens the full-screen flow.
> Native apps use the iOS, Android, React Native or Flutter SDKs.

The JavaScript SDK uses the integration's API key in the browser (by Veriff's
design); the shared secret stays on the server. The SDK methods need a real
test integration, so they're disabled in mock mode. Each panel shows the code
for that method next to what Jane sees.

Implementation notes on every feature (how it works, limits, gotchas) are served at `/readme`, also linked at the bottom of the left menu.

## How it works

| Piece | Where | What it shows |
|---|---|---|
| Create session | `server.js` → `createSession` | `POST /v1/sessions` with `X-AUTH-CLIENT`; returns `verification.url` |
| Start the flow | `public/app.js` → `startWithBackend`, `mountJsSdk` | Backend API, JS SDK redirect or InContext |
| SDK events | `/api/client-event` | `onSession` and InContext `onEvent` messages in the console |
| Webhooks | `server.js` → `/webhooks/veriff` | Verifies `X-HMAC-SIGNATURE` = HMAC-SHA256(raw body, shared secret); event (started/submitted) vs decision |
| Polling fallback | `GET /api/sessions/:id/decision` | `GET /v1/sessions/{id}/decision`, signature over the session id |
| One user across products | `vendorData` | Same ID on every session, returned untouched in every webhook |
| Per-product integrations | `products.js` → `apiKeyEnv` | Some products need their own integration / API key |
| Live console | `/events` (SSE) | Every request, response, webhook and error |
| Developer tools · Error scenarios | `SCENARIOS` / `runScenario` in `server.js` | One-click wrong calls (bad API key, http callback, bad GET signature, unknown session, forged webhook), each with the fix |
| Developer tools · Webhook signature checker | `/api/tools/verify-signature`, `diagnoseSignature` | Checks a webhook's `X-HMAC-SIGNATURE` with this demo's secret (server-side, never returns the expected signature) or with a pasted secret (in the browser, Web Crypto); explains common mistakes |
| Session explorer | `sessionMedia`, `downloadMedia`, `personData`, `submitDeviceData` | Device data (`POST /collected-data`, sent when the session is created), photos (`GET /attempts` → `GET /attempts/{id}/media` → `GET /media/{id}`, proxied so the key stays server-side), person data (`GET /person`) |
| Developer tools · Mobile SDKs | `public/mobile-sdks.js` | iOS, Android, React Native and Flutter snippets: the app opens `verification.url` from your backend; the SDK result isn't the decision |
| Copy as cURL | `curl*` helpers in `server.js` | Each API request (and each received webhook, as a signed replay) copyable as a shell command; keys stay as `$VERIFF_API_KEY` / `$VERIFF_SHARED_SECRET` |

## Storyline (from the product map)

| Step | Moment | Product | Status |
|---|---|---|---|
| 1 | Sign-up | Identity Verification + Fraud Protect | ✅ wired |
| 2 | US market path | Database Verification | needs Veriff setup |
| 3 | Add address | Proof of Address | needs Veriff setup |
| 4 | Compliance check | AML Screening | needs Veriff setup |
| 5 | Credit application | Unstructured Docs | needs Veriff setup |
| 6 | New phone / big transfer | Biometric Authentication | needs Veriff setup |
| 7 | Age-restricted purchase | Age Estimation → Age Validation | needs Veriff setup |
| 8 | Business account | Business Verification + KYB | needs Veriff setup |

Steps 2–8 each need a separate integration or features configured on Veriff's
side by a Solutions Engineer; none run on a standard test integration. Each
planned step lists what it needs (`requires` in `products.js`).

Failure paths to script: **resubmission** (blurry photo; in SDK sessions the
`resubmission_requested` decision webhook arrives ~5 minutes later), **decline**
(tampered document, then show it in Station). Keep pre-recorded videos as backup.

Audience cuts: executive 5 min = steps 1 and 6 + Station; technical 20 min = all
steps with the console; iGaming = 1, 6, 7; lending = 1–5; marketplaces = 1, 6, 8.

## Next steps

- [ ] Verify against the current Veriff docs (devdocs.veriff.com): headers,
      signature scheme, decision payload fields, status codes
- [ ] Test the JS SDK methods against the test integration (check the `host` option
      matches your API URL)
- [ ] QR hand-off to the phone for the Backend API method
- [ ] Simple password before deploying publicly (the demo uses your API key)
- [ ] Wire steps 2–8: check each product's docs for its own integration,
      endpoints and webhook payloads; flip `wired: true` in `products.js`
- [ ] Add a metrics strip: time-to-decision, steps, drop-off
- [ ] Industry toggles (skins / step subsets per vertical)
