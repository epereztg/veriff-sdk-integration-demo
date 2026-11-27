// The "Jane at Acme Bank" storyline: one step per Veriff product.
// Each product can use its own Veriff integration (its own API key) — set the
// env var named in apiKeyEnv (and its shared secret in secretEnv); otherwise the
// main VERIFF_API_KEY / VERIFF_SHARED_SECRET are used.
// wired: true = the flow runs end to end in this demo; false = still to build.
// requires: what Veriff must set up before the step can run (shown on planned steps).
// docs: links shown under the step title (developer docs where Veriff publishes them,
// otherwise the product page).

const PRODUCTS = {
  idv: {
    id: 'idv', step: 1, moment: 'Sign-up',
    name: 'Identity Verification + Fraud Protect',
    pitch: 'Jane scans her ID and takes a selfie.',
    docs: [{ label: 'Identity Verification docs', url: 'https://devdocs.veriff.com/docs/identity-verification' }],
    apiKeyEnv: 'VERIFF_API_KEY_IDV', secretEnv: 'VERIFF_SHARED_SECRET_IDV', wired: true,
  },
  database: {
    id: 'database', step: 2, moment: 'US market path',
    name: 'Database Verification',
    pitch: 'Data-only check for a lower-friction market.',
    requires: { summary: "Needs a separate integration, configured on Veriff's side by a Solutions Engineer.", details: ['Runs standalone (data only, "Light KYC") or as an add-on to Identity Verification.', "API flow: POST /v1/sessions with the person's data, PATCH to submitted, then the decision webhook or GET /decision.", 'Results per field (name, date of birth, address, SSN…) in additionalVerifiedData.validationResults.'] },
    docs: [{ label: 'Database Verification docs', url: 'https://devdocs.veriff.com/docs/registries' }],
    apiKeyEnv: 'VERIFF_API_KEY_DATABASE', secretEnv: 'VERIFF_SHARED_SECRET_DATABASE', wired: false,
  },
  poa: {
    id: 'poa', step: 3, moment: 'Add address',
    name: 'Proof of Address',
    pitch: 'A utility bill becomes a structured address.',
    requires: { summary: "Needs a separate integration and configuration on Veriff's side by a Solutions Engineer.", details: ['Address matching, address validation and accepted document types are also enabled by Veriff.', 'One document image per session; results in additionalVerifiedData.proofOfAddress.'] },
    docs: [{ label: 'Proof of Address docs', url: 'https://devdocs.veriff.com/docs/proof-of-address-verification' }],
    apiKeyEnv: 'VERIFF_API_KEY_POA', secretEnv: 'VERIFF_SHARED_SECRET_POA', wired: false,
  },
  aml: {
    id: 'aml', step: 4, moment: 'Compliance check',
    name: 'AML Screening',
    pitch: 'Her verified name is screened; monitoring stays on.',
    requires: { summary: 'Needs the PEP & Sanctions feature configured by a Solutions Engineer, on a separate integration.', details: ['Results arrive on the watchlist-screening webhook (or GET /watchlist-screening), not the decision webhook.', 'Ongoing monitoring and hit review are handled with PATCH /watchlist-screening.'] },
    docs: [{ label: 'AML Screening docs', url: 'https://devdocs.veriff.com/docs/aml-screening-solution' }],
    apiKeyEnv: 'VERIFF_API_KEY_AML', secretEnv: 'VERIFF_SHARED_SECRET_AML', wired: false,
  },
  docs: {
    id: 'docs', step: 5, moment: 'Credit application',
    name: 'Unstructured Docs',
    pitch: 'A payslip becomes structured income data.',
    requires: { summary: "Needs its own integration: the Identity Verification and Proof of Address integrations can't be reused.", details: ['Document types and extractable fields are configured by a Solutions Engineer, not in the Customer Portal.', 'Extracted data comes back under verification.udocs.'] },
    docs: [{ label: 'Unstructured Docs docs', url: 'https://devdocs.veriff.com/docs/unstructured-docs' }],
    apiKeyEnv: 'VERIFF_API_KEY_DOCS', secretEnv: 'VERIFF_SHARED_SECRET_DOCS', wired: false,
  },
  biometric: {
    id: 'biometric', step: 6, moment: 'New phone / big transfer',
    name: 'Biometric Authentication',
    pitch: 'Selfie re-login matched to her onboarding face.',
    requires: { summary: 'Needs two integrations configured by Veriff: a selfie enrollment integration and an authentication integration linked to it.', details: ['Jane first needs an approved enrollment session; the login session must reuse the same vendorData or endUserId.', 'Results under verification.biometricAuthentication.'] },
    docs: [{ label: 'Biometric Authentication docs', url: 'https://devdocs.veriff.com/docs/biometric-authentication' }],
    apiKeyEnv: 'VERIFF_API_KEY_BIOMETRIC', secretEnv: 'VERIFF_SHARED_SECRET_BIOMETRIC', wired: false,
  },
  age: {
    id: 'age', step: 7, moment: 'Age-restricted purchase',
    name: 'Age Estimation → Age Validation',
    pitch: 'Face estimate first, document only if borderline.',
    requires: { summary: 'Age Estimation needs a separate integration set up by a Solutions Engineer.', details: ['Selfie only, no document; results include estimatedAge under additionalVerifiedData.', "Age Validation has no public developer docs yet: ask how it's configured."] },
    docs: [{ label: 'Age Estimation docs', url: 'https://devdocs.veriff.com/docs/age-estimation' }, { label: 'Age Validation product page', url: 'https://www.veriff.com/product/age-validation' }],
    apiKeyEnv: 'VERIFF_API_KEY_AGE', secretEnv: 'VERIFF_SHARED_SECRET_AGE', wired: false,
  },
  kyb: {
    id: 'kyb', step: 8, moment: 'Business account',
    name: 'Business Verification + KYB',
    pitch: 'Registry check on her company; owners via IDV + AML.',
    requires: { summary: 'No public developer docs yet.', details: ["Veriff's product page offers sign-up to a limited access program for KYB.", 'Ask internally how Business Verification and KYB are integrated today.'] },
    docs: [{ label: 'KYB product page', url: 'https://www.veriff.com/product/know-your-business' }],
    apiKeyEnv: 'VERIFF_API_KEY_KYB', secretEnv: 'VERIFF_SHARED_SECRET_KYB', wired: false,
  },
};

// Ways to start the web flow. Shown as the integration-method menu in the UI.
const METHODS = [
  {
    id: 'api',
    label: 'Backend API',
    tagline: 'Your server creates the session',
    summary: 'Your backend calls POST /v1/sessions with the API key and returns the session URL. The browser only opens it. Best control: you set vendorData and person data server-side.',
    needsLive: false,
  },
  {
    id: 'sdk-redirect',
    label: 'JS SDK · Redirect',
    tagline: 'Veriff form, then full-page redirect',
    summary: 'The JavaScript SDK renders a small form and creates the session from the browser. onSession receives the URL and the page redirects to the Veriff flow; Veriff sends the user back to the callback URL.',
    needsLive: true,
  },
  {
    id: 'sdk-incontext',
    label: 'JS SDK · InContext',
    tagline: 'Veriff flow in a modal on your page',
    summary: 'Same JavaScript SDK form, but onSession hands the URL to the InContext SDK, which opens the flow in an overlay. The user never leaves your page, and onEvent reports STARTED, SUBMITTED, FINISHED or CANCELED.',
    needsLive: true,
  },
  {
    id: 'sdk-embedded',
    label: 'JS SDK · Embedded',
    tagline: 'Veriff flow inside your page',
    summary: 'The InContext SDK again, with embedded: true. Instead of a modal, the flow renders in an element of your page (embeddedOptions.rootElementID), so it looks like part of your own product. Container at least 600×680 px; 800×800 is optimal.',
    note: 'Web only. Embedded mode is for desktop browsers: on mobile devices the SDK ignores it and opens the full-screen flow. Native apps use the iOS, Android, React Native or Flutter SDKs instead.',
    needsLive: true,
  },
];

module.exports = { PRODUCTS, METHODS };
