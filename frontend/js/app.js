import { api, streamChat, getToken, setToken, clearToken, ApiError } from './api.js';
import { renderMarkdown, escapeHtml } from './markdown.js';

/* ============================================================
   Constants and state
   ============================================================ */

const $ = (id) => document.getElementById(id);

const ICONS = {
  spark: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" fill="currentColor"/></svg>`,
  check: `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  flag: `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 14V2.8c2.2-1.4 4.4 1.4 6.6 0 1-.6 1.7-.7 2.4-.5v6.2c-2.2 1.4-4.4-1.4-6.6 0-.8.5-1.6.6-2.4.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10h17M8 2.8v4M16 2.8v4M8 14l2 2 4-4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  chart: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 20V12M9.3 20V6M14.7 20v-6M20 20V8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M3 20h18" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity=".5"/></svg>`,
  activity: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12h4l2.5-6 4 12 2.5-6h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 16V4M8 8l4-4 4 4M4.5 15.5v2A2.5 2.5 0 007 20h10a2.5 2.5 0 002.5-2.5v-2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  message: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6.5A2.5 2.5 0 016.5 4h11A2.5 2.5 0 0120 6.5v8a2.5 2.5 0 01-2.5 2.5H10l-4.8 3.6V17H6.5A2.5 2.5 0 014 14.5v-8z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`
};

const TOOL_META = {
  rag_retrieval: { label: 'Resume retrieval', badge: 'RAG' },
  company_research: { label: 'Company research', badge: 'CO' },
  salary_data: { label: 'Salary data', badge: '₹' },
  behavioral_bank: { label: 'Behavioral bank', badge: 'BH' },
  study_planner: { label: 'Study planner', badge: 'SP' },
  weakness_track: { label: 'Weakness tracker', badge: 'WT' },
  mock_interview: { label: 'Mock interview', badge: 'MI' },
  coaching_tip: { label: 'Coaching tip', badge: 'CT' },
  ats_scan: { label: 'ATS scan', badge: 'ATS' }
};

const ISSUE_LABELS = {
  too_brief: 'Too brief',
  rambling: 'Rambling',
  no_metrics: 'Missing metrics',
  we_not_i: 'Weak ownership',
  filler_overuse: 'Filler words',
  no_result: 'Missing result',
  no_structure: 'Missing structure'
};

const VIEW_META = {
  chat: { eyebrow: 'Workspace', title: 'Interview coach' },
  plan: { eyebrow: 'Preparation', title: 'Study plan' },
  weakness: { eyebrow: 'Feedback', title: 'Weakness dashboard' }
};

const state = {
  user: null,
  resume: null,
  health: null,
  status: null,
  quota: null,
  byok: null,
  captcha: null,
  messages: [],
  plan: null,
  weakness: null,
  view: 'chat',
  authMode: 'login',
  streaming: false,
  uploading: false,
  trace: [],
  traceSwitches: [],
  iteration: 0,
  maxIterations: 5,
  autoScroll: true,
  abortController: null,
  planBusy: false,
  expiring: false,
  demo: false,
  provider: null,
  model: null,
  stopRequested: false,
  requestId: null
};

const dom = {
  authView: $('auth-view'),
  authForm: $('auth-form'),
  authEmail: $('auth-email'),
  authPassword: $('auth-password'),
  authTitle: $('auth-title'),
  authSubtitle: $('auth-subtitle'),
  authHint: $('auth-hint'),
  authError: $('auth-error'),
  authSubmit: $('auth-submit'),
  authModeText: $('auth-mode-text'),
  authConsent: $('auth-consent'),
  consentRow: $('consent-row'),
  captchaContainer: $('captcha-container'),
  demoButton: $('demo-button'),
  appView: $('app-view'),
  sidebar: $('sidebar'),
  sidebarScrim: $('sidebar-scrim'),
  sidebarClose: $('sidebar-close'),
  menuToggle: $('menu-toggle'),
  userEmail: $('user-email'),
  userAvatar: $('user-avatar'),
  logoutButton: $('logout-button'),
  sidebarMode: $('sidebar-mode'),
  sidebarModel: $('sidebar-model'),
  privacyLink: $('privacy-link'),
  modePill: $('mode-pill'),
  quotaPill: $('quota-pill'),
  settingsButton: $('settings-button'),
  viewEyebrow: $('view-eyebrow'),
  viewTitle: $('view-title'),
  chatView: $('chat-view'),
  planView: $('plan-view'),
  weaknessView: $('weakness-view'),
  planContent: $('plan-content'),
  weaknessContent: $('weakness-content'),
  messages: $('messages'),
  composer: $('composer'),
  input: $('composer-input'),
  sendButton: $('send-button'),
  stopButton: $('stop-button'),
  composerStatus: $('composer-status'),
  charCount: $('char-count'),
  quickChips: $('quick-chips'),
  resumeContent: $('resume-content'),
  resumeInput: $('resume-input'),
  resumeState: $('resume-state'),
  newChat: $('new-chat'),
  navChatBadge: $('nav-chat-badge'),
  navPlanCount: $('nav-plan-count'),
  navWeaknessCount: $('nav-weakness-count'),
  tracePanel: $('trace-panel'),
  traceToggle: $('trace-toggle'),
  traceScrim: $('trace-scrim'),
  traceClear: $('trace-clear'),
  traceList: $('trace-list'),
  traceSwitches: $('trace-switches'),
  traceCount: $('trace-count'),
  traceLatency: $('trace-latency'),
  tracePass: $('trace-pass'),
  traceBadge: $('trace-badge'),
  consentModal: $('consent-modal'),
  consentAccept: $('consent-accept'),
  consentDecline: $('consent-decline'),
  settingsModal: $('settings-modal'),
  settingsClose: $('settings-close'),
  byokList: $('byok-list'),
  settingsClearHistory: $('settings-clear-history'),
  deleteAccountPassword: $('delete-account-password'),
  deleteAccountButton: $('delete-account-button'),
  toastStack: $('toast-stack')
};

/* ============================================================
   Helpers
   ============================================================ */

function initials(email) {
  const local = String(email || '?').split('@')[0];
  const parts = local.split(/[._-]+/).filter(Boolean);
  const value = `${parts[0]?.[0] || '?'}${parts[1]?.[0] || ''}`;
  return value.toUpperCase();
}

function truncate(value, length) {
  const text = String(value ?? '');
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function formatMs(ms) {
  const value = Number(ms) || 0;
  if (value < 1000) return `${Math.round(value)}ms`;
  return `${(value / 1000).toFixed(1)}s`;
}

function parseDate(value) {
  if (!value) return null;
  let normalized = value;
  if (typeof value === 'string' && !/[zZ]|[+-]\d\d:?\d\d$/.test(value)) {
    normalized = `${value.replace(' ', 'T')}Z`;
  }
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function shortDate(value) {
  const date = parseDate(value);
  return date ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—';
}

function titleCase(value) {
  return String(value || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function errorText(error) {
  if (!(error instanceof ApiError)) return error?.message || 'Something went wrong.';
  if (Array.isArray(error.details) && error.details.length > 0) {
    return `${error.message} ${error.details.map((detail) => detail.message).join(' ')}`;
  }
  return error.message;
}

function showToast(message, { error = false, duration = 4200 } = {}) {
  const node = document.createElement('div');
  node.className = `toast${error ? ' is-error' : ''}`;
  node.textContent = message;
  node.style.transition = 'opacity .2s ease, transform .2s ease';
  dom.toastStack.append(node);
  window.setTimeout(() => {
    node.style.opacity = '0';
    node.style.transform = 'translateY(6px)';
    window.setTimeout(() => node.remove(), 220);
  }, duration);
}

function scrollToBottom(force = false) {
  if (force || state.autoScroll) {
    dom.messages.scrollTop = dom.messages.scrollHeight;
    state.autoScroll = true;
  }
}

function isNearBottom() {
  return dom.messages.scrollHeight - dom.messages.scrollTop - dom.messages.clientHeight < 140;
}

function resizeComposer() {
  dom.input.style.height = 'auto';
  dom.input.style.height = `${Math.min(dom.input.scrollHeight, 170)}px`;
  dom.charCount.textContent = `${dom.input.value.length} / 8000`;
}

function updateComposer() {
  dom.sendButton.disabled = state.streaming;
  dom.stopButton.hidden = !state.streaming;
  dom.input.disabled = false;
  resizeComposer();
}

/* ============================================================
   Auth
   ============================================================ */

function setAuthMode(mode) {
  state.authMode = mode;
  const register = mode === 'register';

  document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
    const active = tab.dataset.authTab === mode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });

  dom.authTitle.textContent = register ? 'Create your account' : 'Welcome back';
  dom.authSubtitle.textContent = register
    ? 'Set up a private workspace and start with your resume.'
    : 'Sign in to pick up where your preparation left off.';
  dom.authHint.textContent = register
    ? 'Use at least 8 characters. Passwords are hashed with bcrypt.'
    : 'Use at least 8 characters. Passwords are hashed with bcrypt.';
  dom.authPassword.autocomplete = register ? 'new-password' : 'current-password';
  dom.consentRow.hidden = !register;
  if (!register) dom.authConsent.checked = false;
  dom.authSubmit.querySelector('span').textContent = register ? 'Create account' : 'Sign in';
  dom.authError.hidden = true;
}

function captchaToken() {
  if (!state.captcha?.enabled) return undefined;
  try {
    if (state.captcha.provider === 'turnstile') return window.turnstile?.getResponse?.() || undefined;
    if (state.captcha.provider === 'hcaptcha') return window.hcaptcha?.getResponse?.() || undefined;
  } catch {
    return undefined;
  }
  return undefined;
}

function resetCaptcha() {
  try {
    if (state.captcha?.provider === 'turnstile') window.turnstile?.reset?.();
    if (state.captcha?.provider === 'hcaptcha') window.hcaptcha?.reset?.();
  } catch {
    // ignore
  }
}

function renderCaptcha() {
  const captcha = state.captcha;
  if (!captcha?.enabled || !captcha.site_key) {
    dom.captchaContainer.hidden = true;
    dom.captchaContainer.innerHTML = '';
    return;
  }
  if (dom.captchaContainer.dataset.provider === captcha.provider) return;

  dom.captchaContainer.hidden = false;
  dom.captchaContainer.dataset.provider = captcha.provider;
  dom.captchaContainer.innerHTML =
    captcha.provider === 'turnstile'
      ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(captcha.site_key)}" data-theme="dark"></div>`
      : `<div class="h-captcha" data-sitekey="${escapeHtml(captcha.site_key)}" data-theme="dark"></div>`;

  if (!document.querySelector(`script[src="${captcha.script_url}"]`)) {
    const script = document.createElement('script');
    script.src = captcha.script_url;
    script.async = true;
    script.defer = true;
    document.head.append(script);
  } else if (captcha.provider === 'turnstile') {
    window.turnstile?.render?.();
  } else {
    window.hcaptcha?.render?.();
  }
}

function showAuthError(message) {
  dom.authError.textContent = message;
  dom.authError.hidden = false;
}

function showAuth() {
  dom.appView.hidden = true;
  dom.authView.hidden = false;
  hideConsent();
  closeSettings();
  document.body.classList.remove('sidebar-visible', 'trace-visible');
  dom.sidebarScrim.hidden = true;
  dom.traceScrim.hidden = true;
  renderCaptcha();
  window.setTimeout(() => dom.authEmail.focus(), 60);
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  dom.authError.hidden = true;

  const email = dom.authEmail.value.trim();
  const password = dom.authPassword.value;
  if (!email || !password) {
    showAuthError('Enter your email and password.');
    return;
  }

  const register = state.authMode === 'register';
  if (register && !dom.authConsent.checked) {
    showAuthError('Please accept the privacy notice to create an account.');
    return;
  }

  const label = dom.authSubmit.querySelector('span');
  const original = label.textContent;
  dom.authSubmit.disabled = true;
  label.textContent = register ? 'Creating account…' : 'Signing in…';

  try {
    const data = await api(register ? '/auth/register' : '/auth/login', {
      method: 'POST',
      body: {
        email,
        password,
        ...(register ? { accept_privacy: true } : {}),
        ...(captchaToken() ? { captcha_token: captchaToken() } : {})
      }
    });
    setToken(data.token);
    state.user = data.user;
    dom.authForm.reset();
    await enterApp();
    showToast(register ? 'Account created. Upload a resume or ask the coach anything.' : 'Welcome back.');
  } catch (error) {
    resetCaptcha();
    showAuthError(errorText(error));
  } finally {
    dom.authSubmit.disabled = false;
    label.textContent = original;
  }
}

async function demoLogin() {
  if (state.demo === false) return;
  const suffix = Math.random().toString(36).slice(2, 8);
  const email = `demo-${suffix}@talentgpt.local`;
  const password = `demo-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  dom.demoButton.disabled = true;
  try {
    const data = await api('/auth/register', {
      method: 'POST',
      body: {
        email,
        password,
        accept_privacy: true,
        ...(captchaToken() ? { captcha_token: captchaToken() } : {})
      }
    });
    setToken(data.token);
    state.user = data.user;
    await enterApp();
    showToast('Demo workspace ready. Upload a resume or ask the coach anything.');
  } catch (error) {
    resetCaptcha();
    showAuthError(errorText(error));
  } finally {
    dom.demoButton.disabled = false;
  }
}

async function logout() {
  state.abortController?.abort();
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch {
    // Local logout still succeeds if the server is unreachable.
  }
  clearToken();
  state.user = null;
  state.resume = null;
  state.messages = [];
  state.plan = null;
  state.weakness = null;
  state.status = null;
  state.quota = null;
  state.trace = [];
  state.traceSwitches = [];
  state.iteration = 0;
  state.streaming = false;
  state.stopRequested = false;
  dom.authForm.reset();
  updateComposer();
  renderResume();
  renderMessages();
  resetTrace();
  showAuth();
  showToast('Signed out.');
}

function sessionExpired() {
  if (state.expiring) return;
  state.expiring = true;
  clearToken();
  state.user = null;
  state.abortController?.abort();
  showAuth();
  showToast('Your session expired. Please sign in again.', { error: true });
  window.setTimeout(() => {
    state.expiring = false;
  }, 1000);
}

/* ============================================================
   Bootstrap and health
   ============================================================ */

function providerLabel(provider) {
  return provider === 'demo' ? 'Demo' : titleCase(provider || 'AI');
}

function quotaText(quota) {
  if (!quota) return 'Quota —';
  return `${quota.remaining} / ${quota.limit} left today`;
}

function updateStatusBar() {
  const status = state.status;
  const health = state.health;
  const active = status?.llm?.active || health?.provider || 'demo';
  const providerInfo = status?.llm?.available?.find((entry) => entry.name === active);
  const model = providerInfo?.model || health?.model || 'demo-agent';
  state.provider = active;
  state.model = model;

  if (!health) {
    dom.modePill.innerHTML = '<span class="status-dot"></span> Offline';
    dom.sidebarMode.innerHTML = '<span class="status-dot"></span> Offline';
    dom.sidebarModel.textContent = 'Start the API';
    dom.authModeText.textContent = 'Could not reach the API. Start the server to continue.';
    dom.demoButton.hidden = true;
    dom.quotaPill.hidden = true;
    return;
  }

  const demo = Boolean(health.demo_mode) || active === 'demo';
  const demoAvailable =
    demo || (health.llm?.available || []).some((provider) => provider.name === 'demo');
  state.demo = demoAvailable;
  const label = demo ? 'Demo mode' : `${providerLabel(active)} · ${truncate(model, 22)}`;
  dom.modePill.innerHTML = `<span class="status-dot"></span> ${escapeHtml(label)}`;
  dom.modePill.classList.toggle('pill-demo', demo);
  dom.sidebarMode.innerHTML = `<span class="status-dot"></span> ${demo ? 'Demo' : 'Live'}`;
  dom.sidebarModel.textContent = demo ? 'No API key needed' : truncate(model, 28);
  dom.authModeText.textContent = demo
    ? 'Demo mode is available — no API key needed.'
    : `${providerLabel(active)} is connected — live agent mode.`;
  dom.demoButton.hidden = !demoAvailable;
  dom.quotaPill.hidden = false;
  dom.quotaPill.textContent = quotaText(state.quota);
  dom.composerStatus.innerHTML = demo
    ? '<span class="status-dot"></span> Demo provider · real tools · max 5 passes'
    : `<span class="status-dot"></span> ${escapeHtml(providerLabel(active))} chooses the tools · max 5 passes`;
}

async function loadHealth() {
  try {
    state.health = await api('/health');
    state.captcha = state.health?.features?.captcha || null;
  } catch {
    state.health = null;
  }
  updateStatusBar();
  renderCaptcha();
}

async function loadStatus() {
  if (!getToken()) return;
  try {
    state.status = await api('/status');
    state.quota = state.status.quota || state.quota;
    state.captcha = state.status.captcha || state.captcha;
    if (state.status.byok) state.byok = state.status.byok;
    if (state.status.consent) {
      state.user = {
        ...state.user,
        consent_at: state.status.consent.accepted ? state.user?.consent_at || new Date().toISOString() : null,
        consent_current: state.status.consent.current,
        consent_required: state.status.consent.required
      };
    }
    updateStatusBar();
    const needsConsent =
      state.status.consent?.required &&
      (!state.status.consent.accepted || !state.status.consent.current);
    if (needsConsent) showConsent();
    else hideConsent();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
  }
}

async function enterApp() {
  dom.authView.hidden = true;
  dom.appView.hidden = false;
  dom.userEmail.textContent = state.user.email;
  dom.userEmail.title = state.user.email;
  dom.userAvatar.textContent = initials(state.user.email);
  switchView('chat');
  updateComposer();
  resetTrace();

  await Promise.allSettled([
    loadHealth(),
    loadStatus(),
    loadResume(),
    loadHistory(),
    loadPlan(),
    loadWeakness()
  ]);
  scrollToBottom(true);
}

/* ============================================================
   Resume
   ============================================================ */

function renderResume() {
  dom.resumeState.className = 'resume-state';
  if (state.resume) {
    dom.resumeState.classList.add('is-ready');
    dom.resumeState.innerHTML = '<span class="status-dot"></span> Indexed';
  } else {
    dom.resumeState.innerHTML = '<span class="status-dot"></span> Not uploaded';
  }

  if (state.uploading) {
    dom.resumeContent.innerHTML = `
      <div class="resume-progress"><span class="spinner"></span><span>Parsing and indexing your resume…</span></div>`;
    return;
  }

  if (state.resume) {
    const extension = (state.resume.filename || 'file').split('.').pop().slice(0, 4).toUpperCase();
    const backend = state.resume.backend === 'python-faiss' ? 'FAISS index' : state.resume.backend === 'js-tfidf' ? 'JS index' : 'Indexed';
    const chunks = Number(state.resume.chunk_count) || 0;
    dom.resumeContent.innerHTML = `
      <div class="resume-file">
        <div class="resume-file-top">
          <span class="file-icon" aria-hidden="true">${escapeHtml(extension)}</span>
          <div style="min-width:0;flex:1">
            <div class="resume-file-name" title="${escapeHtml(state.resume.filename || '')}">${escapeHtml(state.resume.filename || 'Resume')}</div>
            <div class="resume-file-meta">${chunks} chunk${chunks === 1 ? '' : 's'} · ${escapeHtml(backend)}</div>
          </div>
        </div>
        <div class="resume-actions">
          <button class="btn btn-ghost btn-xs" type="button" data-action="replace">Replace</button>
          <button class="btn btn-ghost btn-xs" type="button" data-action="remove">Remove</button>
        </div>
      </div>`;
    return;
  }

  dom.resumeContent.innerHTML = `
    <div class="dropzone" id="dropzone">
      ${ICONS.upload}
      <strong>Drop your resume</strong>
      <span>PDF, DOCX or TXT · up to 10 MB</span>
      <button class="btn btn-ghost btn-xs" type="button" data-action="browse">Browse files</button>
    </div>`;
}

function handleResumeFile(file) {
  if (!file || state.uploading) return;
  const extension = String(file.name).split('.').pop().toLowerCase();
  if (!['pdf', 'docx', 'txt'].includes(extension)) {
    showToast('Upload a PDF, DOCX or TXT resume.', { error: true });
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    showToast('That file is larger than 10 MB.', { error: true });
    return;
  }
  uploadResume(file);
}

async function uploadResume(file) {
  state.uploading = true;
  renderResume();
  try {
    const form = new FormData();
    form.append('resume', file);
    const data = await api('/resume/upload', { method: 'POST', body: form });
    state.resume = { ...data.resume };
    showToast(`Resume indexed into ${data.resume.chunk_count} searchable chunks.`);
    void loadStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  } finally {
    state.uploading = false;
    dom.resumeInput.value = '';
    renderResume();
  }
}

async function deleteResume() {
  if (!window.confirm('Remove your resume and its search index?')) return;
  try {
    await api('/resume', { method: 'DELETE' });
    state.resume = null;
    renderResume();
    showToast('Resume removed.');
    void loadStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  }
}

async function loadResume() {
  try {
    const data = await api('/resume');
    state.resume = data.resume;
    renderResume();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
  }
}

/* ============================================================
   Chat rendering
   ============================================================ */

function renderWelcome() {
  return `
    <section class="welcome">
      <p class="eyebrow"><span class="pulse-dot"></span> Ready when you are</p>
      <h2>Let's get you <em>offer-ready.</em></h2>
      <p>Ask in plain English. Your AI provider picks from nine tools, grounds every answer in your resume, and streams each call into the live trace panel.</p>
      <div class="welcome-grid">
        <div class="welcome-tile"><strong>Resume-grounded</strong><span>Upload once; answers cite your real projects.</span></div>
        <div class="welcome-tile"><strong>9 live tools</strong><span>RAG, company research, salary, ATS and mocks.</span></div>
        <div class="welcome-tile"><strong>Progress that sticks</strong><span>Checklists and weakness trends persist.</span></div>
      </div>
    </section>`;
}

function renderMessageMeta(container, meta) {
  if (!container) return;
  if (!meta) {
    container.innerHTML = '';
    return;
  }
  const bits = [];
  if (meta.provider) {
    bits.push(`${providerLabel(meta.provider)}${meta.model ? ` · ${meta.model}` : ''}`);
  }
  if (meta.tool_calls) bits.push(`${meta.tool_calls} tool call${meta.tool_calls === 1 ? '' : 's'}`);
  if (meta.iterations) bits.push(`${meta.iterations} pass${meta.iterations === 1 ? '' : 'es'}`);
  if (meta.cached) bits.push('cached');
  if (meta.stopped) bits.push('stopped');
  if (meta.demo) bits.push('Demo mode');
  if (meta.usage?.output_tokens) bits.push(`${meta.usage.output_tokens} output tokens`);
  container.innerHTML = bits.map((bit) => `<span>${escapeHtml(bit)}</span>`).join('');
}

function createMessageElement(message) {
  const article = document.createElement('article');
  article.className = `message message-${message.role}`;

  if (message.role === 'user') {
    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = message.content;
    article.append(bubble);
    return article;
  }

  article.innerHTML = `
    <div class="assistant-avatar" aria-hidden="true">${ICONS.spark}</div>
    <div class="message-body">
      <div class="assistant-name"><span>TalentGPT</span><span class="stream-tag" hidden></span></div>
      <div class="assistant-content md"></div>
      <div class="message-meta"></div>
    </div>`;

  const content = article.querySelector('.assistant-content');
  content.innerHTML = renderMarkdown(message.content || '');
  if (message.streaming) content.classList.add('is-streaming');
  if (message.isError) content.classList.add('is-error');
  renderMessageMeta(article.querySelector('.message-meta'), message.meta);
  return article;
}

function renderMessages() {
  dom.messages.innerHTML = '';
  if (state.messages.length === 0) {
    dom.messages.innerHTML = renderWelcome();
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const message of state.messages) {
    fragment.append(createMessageElement(message));
  }
  dom.messages.append(fragment);
  window.requestAnimationFrame(() => scrollToBottom(true));
}

function createStreamingAssistant() {
  const message = { role: 'assistant', content: '', meta: null, streaming: true };
  const element = createMessageElement(message);
  dom.messages.append(element);
  state.messages.push(message);

  const contentEl = element.querySelector('.assistant-content');
  contentEl.innerHTML =
    '<span class="thinking">Choosing a tool <span class="thinking-dots"><i></i><i></i><i></i></span></span>';
  scrollToBottom(true);

  return {
    message,
    element,
    contentEl,
    metaEl: element.querySelector('.message-meta'),
    tagEl: element.querySelector('.stream-tag')
  };
}

function setStreamTag(tagEl, text) {
  if (!tagEl) return;
  tagEl.hidden = !text;
  tagEl.textContent = text || '';
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function stopGeneration() {
  if (!state.streaming) return;
  state.stopRequested = true;
  state.abortController?.abort();
  setStreamTag(document.querySelector('.stream-tag:not([hidden])'), 'stopping…');
  showToast('Stopping the current answer…');
}

async function sendMessage(raw) {
  const text = String(raw || '').trim();
  if (!text || state.streaming) {
    if (state.streaming) showToast('Wait for the current answer to finish, or press Stop.');
    return;
  }
  if (text.length > 8000) {
    showToast('Messages are limited to 8,000 characters.', { error: true });
    return;
  }

  if (state.view !== 'chat') switchView('chat');
  if (state.messages.length === 0) dom.messages.innerHTML = '';

  const userMessage = { role: 'user', content: text, created_at: new Date().toISOString() };
  state.messages.push(userMessage);
  dom.messages.append(createMessageElement(userMessage));

  dom.input.value = '';
  resizeComposer();
  state.autoScroll = true;
  scrollToBottom(true);

  resetTrace();
  const assistant = createStreamingAssistant();
  state.streaming = true;
  state.stopRequested = false;
  updateComposer();
  const controller = new AbortController();
  state.abortController = controller;
  const requestId =
    globalThis.crypto?.randomUUID?.() ||
    `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  state.requestId = requestId;

  let buffer = '';
  let finalMeta = null;
  let serverError = null;
  let stopped = false;

  const applyEvent = (event, data) => {
    if (event === 'open') {
      state.requestId = data.request_id || requestId;
      if (data.quota) {
        state.quota = data.quota;
        updateStatusBar();
      }
      if (data.replayed) setStreamTag(assistant.tagEl, 'Reconnected');
      return;
    }

    if (event === 'queue') {
      if (data.queued) {
        setStreamTag(assistant.tagEl, `queued · #${data.position}`);
        dom.composerStatus.innerHTML = `<span class="status-dot"></span> Queued at position ${escapeHtml(String(data.position))} · ${escapeHtml(String(data.active || 0))} active`;
      } else {
        setStreamTag(assistant.tagEl, 'thinking…');
      }
      return;
    }

    if (event === 'iteration') {
      state.iteration = Number(data.iteration) || 1;
      state.maxIterations = Number(data.max) || 5;
      renderTraceStats();
      setStreamTag(assistant.tagEl, `pass ${state.iteration}/${state.maxIterations}`);
      return;
    }

    if (event === 'provider_switched') {
      addTraceSwitch(data);
      state.provider = data.to || state.provider;
      setStreamTag(assistant.tagEl, `switched to ${providerLabel(data.to)}`);
      showToast(`Provider switched to ${providerLabel(data.to)}.`);
      return;
    }

    if (event === 'provider_retry') {
      setStreamTag(assistant.tagEl, `retrying ${providerLabel(data.provider)}`);
      return;
    }

    if (event === 'assistant_reset') {
      buffer = '';
      assistant.message.content = '';
      assistant.contentEl.innerHTML =
        '<span class="thinking">Provider changed · restarting answer <span class="thinking-dots"><i></i><i></i><i></i></span></span>';
      return;
    }

    if (event === 'tool_call_start') {
      addTraceCall(data);
      setStreamTag(
        assistant.tagEl,
        `pass ${data.iteration || state.iteration} · ${data.name}${data.provider ? ` · ${providerLabel(data.provider)}` : ''}`
      );
      return;
    }

    if (event === 'tool_call_result') {
      completeTraceCall(data);
      setStreamTag(
        assistant.tagEl,
        `pass ${data.iteration || state.iteration} · ${data.name}`
      );
      return;
    }

    if (event === 'assistant_delta') {
      buffer += data.text || '';
      assistant.message.content = buffer;
      assistant.contentEl.classList.remove('is-error');
      assistant.contentEl.innerHTML = renderMarkdown(buffer);
      assistant.contentEl.classList.add('is-streaming');
      scrollToBottom();
      return;
    }

    if (event === 'final') {
      buffer = data.text || buffer;
      finalMeta = data;
      assistant.message.content = buffer;
      assistant.message.meta = data;
      assistant.contentEl.innerHTML = renderMarkdown(buffer);
      assistant.contentEl.classList.remove('is-streaming', 'is-error');
      renderMessageMeta(assistant.metaEl, data);
      setStreamTag(assistant.tagEl, '');
      scrollToBottom();
      return;
    }

    if (event === 'error') {
      if (data.code === 'STOPPED' || state.stopRequested) {
        stopped = true;
        return;
      }
      serverError = data.message || 'The agent could not complete this request.';
      assistant.message.isError = true;
      assistant.message.content = serverError;
      assistant.contentEl.innerHTML = renderMarkdown(serverError);
      assistant.contentEl.classList.add('is-error');
      assistant.contentEl.classList.remove('is-streaming');
      setStreamTag(assistant.tagEl, '');
      showToast(serverError, { error: true });
      return;
    }

    if (event === 'done') {
      if (data.quota) {
        state.quota = data.quota;
        updateStatusBar();
      }
      if (data.stopped) stopped = true;
      return;
    }
  };

  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (attempt > 1) {
        buffer = '';
        finalMeta = null;
        serverError = null;
        assistant.message.content = '';
        assistant.message.meta = null;
        assistant.contentEl.classList.remove('is-error');
        assistant.contentEl.innerHTML =
          '<span class="thinking">Reconnecting to the stream <span class="thinking-dots"><i></i><i></i><i></i></span></span>';
        resetTrace();
      }

      try {
        await streamChat(text, {
          requestId,
          signal: controller.signal,
          onEvent: applyEvent
        });
        break;
      } catch (error) {
        if (error?.name === 'AbortError' || state.stopRequested) {
          stopped = true;
          break;
        }
        if (error instanceof ApiError && error.status === 401) {
          sessionExpired();
          break;
        }
        if (finalMeta) break;

        const retryable =
          error instanceof ApiError &&
          (error.code === 'NETWORK_ERROR' ||
            error.status === 409 ||
            error.status >= 500);
        if (retryable && attempt < 3) {
          showToast(
            error.status === 409
              ? 'The answer is still running. Reconnecting to the same request…'
              : 'Connection dropped. Reconnecting without duplicating your message…'
          );
          await sleep(1200 * attempt);
          continue;
        }
        serverError = errorText(error);
        assistant.message.isError = true;
        assistant.message.content = serverError;
        assistant.contentEl.innerHTML = renderMarkdown(serverError);
        assistant.contentEl.classList.add('is-error');
        assistant.contentEl.classList.remove('is-streaming');
        showToast(serverError, { error: true });
        break;
      }
    }
  } finally {
    state.streaming = false;
    state.stopRequested = false;
    assistant.message.streaming = false;
    assistant.contentEl.classList.remove('is-streaming');
    setStreamTag(assistant.tagEl, '');

    if (stopped) {
      assistant.message.meta = {
        ...(assistant.message.meta || {}),
        stopped: true,
        provider: state.provider,
        model: state.model
      };
      if (!buffer.trim()) {
        assistant.message.content = 'Response stopped.';
        assistant.contentEl.innerHTML = renderMarkdown(assistant.message.content);
      } else {
        assistant.contentEl.innerHTML = `${renderMarkdown(buffer)}<p class="stopped-note">Stopped by you.</p>`;
      }
      renderMessageMeta(assistant.metaEl, assistant.message.meta);
      showToast('Response stopped.');
    } else if (!assistant.message.content && !serverError) {
      assistant.message.content =
        'No response was returned. Check the tool trace, then try rephrasing your question.';
      assistant.contentEl.innerHTML = renderMarkdown(assistant.message.content);
    }

    if (finalMeta) {
      assistant.message.meta = finalMeta;
      renderMessageMeta(assistant.metaEl, finalMeta);
    }
    if (state.abortController === controller) state.abortController = null;
    updateComposer();
    scrollToBottom();
    void refreshAfterChat();
  }
}

async function refreshAfterChat() {
  await Promise.allSettled([loadPlan(), loadWeakness(), loadStatus()]);
}

/* ============================================================
   Tool trace
   ============================================================ */

function summarizeInput(input) {
  if (input === undefined || input === null) return '';
  if (typeof input === 'string') return truncate(input, 80);
  if (typeof input !== 'object') return String(input);
  return truncate(
    Object.entries(input)
      .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(' · '),
    88
  );
}

function renderTraceStats() {
  const completedLatency = state.trace.reduce((sum, call) => sum + (Number(call.latency_ms) || 0), 0);
  dom.traceCount.textContent = String(state.trace.length);
  dom.traceLatency.textContent = formatMs(completedLatency);
  dom.tracePass.textContent = state.iteration
    ? `${state.iteration}/${state.maxIterations}`
    : '—';
  dom.traceBadge.textContent = String(state.trace.length);
}

function renderTraceSwitches() {
  if (!state.traceSwitches.length) {
    dom.traceSwitches.hidden = true;
    dom.traceSwitches.innerHTML = '';
    return;
  }
  dom.traceSwitches.hidden = false;
  dom.traceSwitches.innerHTML = state.traceSwitches
    .map(
      (entry) =>
        `<div class="trace-switch"><span>↪ ${escapeHtml(providerLabel(entry.from))} → ${escapeHtml(
          providerLabel(entry.to)
        )}</span><span>${escapeHtml(entry.reason || 'unavailable')}</span></div>`
    )
    .join('');
}

function addTraceSwitch(data) {
  state.traceSwitches.push({
    from: data.from,
    to: data.to,
    reason: data.reason,
    at: Date.now()
  });
  renderTraceSwitches();
}

function renderTrace() {
  renderTraceStats();
  renderTraceSwitches();

  if (state.trace.length === 0) {
    dom.traceList.innerHTML = `
      <div class="trace-empty">
        ${ICONS.activity}
        <strong>No tool calls yet</strong>
        <span>Ask about a company, your resume or a mock interview. Calls, provider and latency appear here live.</span>
      </div>`;
    return;
  }

  dom.traceList.innerHTML = state.trace
    .map((call) => {
      const meta = TOOL_META[call.name] || {
        label: call.name,
        badge: String(call.name || '?').slice(0, 3).toUpperCase()
      };
      const running = call.status === 'running';
      const status = running ? 'running' : call.is_error ? 'error' : 'done';
      const statusLabel = running ? 'running' : call.is_error ? 'error' : 'done';
      const latency = running ? '…' : formatMs(call.latency_ms);
      const input = JSON.stringify(call.input ?? {}, null, 2);
      const result =
        call.result === undefined ? 'Waiting for result…' : JSON.stringify(call.result, null, 2);
      const provider = call.provider
        ? `${providerLabel(call.provider)}${call.model ? ` · ${call.model}` : ''}`
        : '';

      return `
        <details class="trace-item${call.is_error ? ' is-error' : ''}"${call.is_error ? ' open' : ''}>
          <summary>
            <span class="trace-badge" title="${escapeHtml(meta.label)}">${escapeHtml(meta.badge)}</span>
            <span class="trace-main">
              <span class="trace-name">${escapeHtml(call.name)}</span>
              <span class="trace-summary">${escapeHtml(summarizeInput(call.input)) || 'no input'}</span>
            </span>
            <span class="trace-side">
              <span class="trace-latency">${escapeHtml(latency)}</span>
              <span class="trace-state is-${status}">${statusLabel}</span>
            </span>
          </summary>
          <div class="trace-details">
            ${provider ? `<p class="trace-provider">${escapeHtml(provider)}${call.cached ? ' · cached' : ''}${call.repaired ? ' · repaired args' : ''}</p>` : ''}
            <h4>Input</h4>
            <pre>${escapeHtml(input)}</pre>
            <h4>Result</h4>
            <pre>${escapeHtml(result)}</pre>
          </div>
        </details>`;
    })
    .join('');
}

function resetTrace() {
  state.trace = [];
  state.traceSwitches = [];
  state.iteration = 0;
  renderTrace();
}

function addTraceCall(data) {
  state.trace.push({
    id: data.id || `call-${state.trace.length + 1}`,
    name: data.name,
    input: data.input,
    iteration: data.iteration || state.iteration || 1,
    provider: data.provider,
    model: data.model,
    status: 'running'
  });
  renderTrace();
  dom.traceList.scrollTop = dom.traceList.scrollHeight;
}

function completeTraceCall(data) {
  const call = state.trace.find((entry) => entry.id === data.id);
  if (!call) return;
  call.status = 'done';
  call.result = data.result;
  call.is_error = Boolean(data.is_error);
  call.latency_ms = data.latency_ms;
  call.provider = data.provider || call.provider;
  call.model = data.model || call.model;
  call.cached = Boolean(data.cached);
  call.repaired = Boolean(data.repaired);
  renderTrace();
}

function setTraceVisible(force) {
  const open =
    typeof force === 'boolean'
      ? force
      : !document.body.classList.contains('trace-visible');
  document.body.classList.toggle('trace-visible', open);
  dom.traceScrim.hidden = !open;
  dom.traceToggle.setAttribute('aria-expanded', String(open));
}

/* ============================================================
   Study plan
   ============================================================ */

function updatePlanBadge() {
  if (!state.plan?.items?.length) {
    dom.navPlanCount.hidden = true;
    return;
  }
  const done = state.plan.items.filter((item) => item.done).length;
  dom.navPlanCount.hidden = false;
  dom.navPlanCount.textContent = `${done}/${state.plan.items.length}`;
}

function renderPlan() {
  updatePlanBadge();
  const plan = state.plan;

  if (!plan) {
    dom.planContent.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">${ICONS.calendar}</span>
        <h2>No study plan yet</h2>
        <p>Ask the coach for a day-by-day roadmap. It will save the checklist here and remember every tick across sessions.</p>
        <button class="btn btn-primary" type="button" data-prompt="Make me a 7 day study plan for a backend engineer role">Build a 7-day plan</button>
      </div>`;
    return;
  }

  const items = plan.items || [];
  const done = items.filter((item) => item.done).length;
  const total = items.length || 1;
  const percent = Math.round((done / total) * 100);
  const company = plan.company ? `Target: ${escapeHtml(plan.company)} · ` : '';

  dom.planContent.innerHTML = `
    <div class="page-head">
      <div>
        <p class="eyebrow">Preparation roadmap</p>
        <h2>${escapeHtml(plan.target_role)}</h2>
        <p>${company}${escapeHtml(plan.track || 'Interview preparation')} · ${items.length} days</p>
      </div>
      <button class="btn btn-ghost btn-sm" type="button" data-prompt="Make me a new 7 day study plan for ${escapeHtml(plan.target_role)}">New plan</button>
    </div>

    <section class="plan-hero">
      <div class="plan-hero-main">
        <p class="eyebrow">Your progress</p>
        <h3>${done === items.length && items.length > 0 ? 'Plan complete. Go get the offer.' : 'One focused day at a time.'}</h3>
        <p>Check items off as you finish. Progress is saved to your account instantly.</p>
      </div>
      <div class="plan-progress">
        <div class="progress-ring" style="--progress:${percent}">
          <strong>${percent}%</strong>
        </div>
        <div class="plan-progress-meta">
          <strong>${done} of ${items.length} done</strong>
          <span>${items.length - done} day${items.length - done === 1 ? '' : 's'} remaining</span>
        </div>
      </div>
    </section>

    <div class="plan-list">
      ${items
        .map(
          (item) => `
        <article class="plan-day${item.done ? ' is-done' : ''}">
          <div class="day-marker">
            <span class="day-number">D${item.day}</span>
            <label class="check" title="Mark day ${item.day} complete">
              <input type="checkbox" data-item-id="${escapeHtml(item.id)}" ${item.done ? 'checked' : ''} aria-label="Mark day ${item.day} complete" />
              <span class="check-box">${ICONS.check}</span>
            </label>
          </div>
          <div class="plan-day-main">
            <div class="plan-day-top">
              <h3 class="plan-day-title">${escapeHtml(item.title)}</h3>
              <span class="plan-day-focus">${escapeHtml(item.focus || plan.track || '')}</span>
            </div>
            <ul class="plan-tasks">
              ${(item.tasks || []).map((task) => `<li>${escapeHtml(task)}</li>`).join('')}
            </ul>
            <div class="plan-milestone">${ICONS.flag}<span>${escapeHtml(item.milestone || '')}</span></div>
          </div>
        </article>`
        )
        .join('')}
    </div>`;
}

async function togglePlanItem(itemId, done) {
  if (!state.plan || state.planBusy) return;
  const item = state.plan.items.find((entry) => entry.id === itemId);
  if (!item) return;
  const previous = item.done;
  state.planBusy = true;
  item.done = done;
  renderPlan();

  try {
    const data = await api(`/study-plan/${state.plan.id}/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: { done }
    });
    state.plan = data.plan;
    renderPlan();
    if (done) showToast('Day complete. Keep the streak going.');
  } catch (error) {
    item.done = previous;
    renderPlan();
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  } finally {
    state.planBusy = false;
  }
}

async function loadPlan() {
  try {
    const data = await api('/study-plan/latest');
    state.plan = data.plan;
    renderPlan();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
  }
}

/* ============================================================
   Weakness dashboard
   ============================================================ */

function updateWeaknessBadge() {
  const attempts = Number(state.weakness?.attempts) || 0;
  if (!attempts) {
    dom.navWeaknessCount.hidden = true;
    return;
  }
  dom.navWeaknessCount.hidden = false;
  dom.navWeaknessCount.textContent = String(attempts);
}

function trendMarkup(trend) {
  if (trend === 'improving') return '<span class="trend-up">↑ Improving</span>';
  if (trend === 'declining') return '<span class="trend-down">↓ Declining</span>';
  return '<span class="trend-flat">→ Stable</span>';
}

function renderWeakness() {
  updateWeaknessBadge();
  const weakness = state.weakness;

  if (!weakness || !weakness.attempts) {
    dom.weaknessContent.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">${ICONS.chart}</span>
        <h2>No answers analysed yet</h2>
        <p>Paste a behavioral answer and the coach will score it for brevity, metrics, ownership, filler words and missing results — then track the trend over time.</p>
        <button class="btn btn-primary" type="button" data-prompt="Give me feedback on my answer: We worked on a project and did a lot of things. It was kind of hard but we made changes and it got better.">Analyse a sample answer</button>
      </div>`;
    return;
  }

  const latest = weakness.latest;
  const scores = weakness.recent_scores || [];
  const issues = weakness.recurring_issues || [];
  const maxCount = Math.max(1, ...issues.map((issue) => Number(issue.count) || 1));
  const latestIssues = latest?.issues || [];

  dom.weaknessContent.innerHTML = `
    <div class="page-head">
      <div>
        <p class="eyebrow">Answer quality</p>
        <h2>Weakness dashboard</h2>
        <p>${weakness.attempts} answer${weakness.attempts === 1 ? '' : 's'} analysed · ${trendMarkup(weakness.trend)}</p>
      </div>
      <button class="btn btn-ghost btn-sm" type="button" data-prompt="Give me feedback on my answer: We worked on a project and did a lot of things. It was kind of hard but we made changes and it got better.">Analyse another</button>
    </div>

    <div class="stat-grid">
      <div class="stat-card accent">
        <span class="stat-label">Latest score</span>
        <strong>${Number(latest?.score) || 0}<small>/100</small></strong>
        <span class="stat-foot">${latest?.word_count || 0} words · ${latestIssues.length} issue${latestIssues.length === 1 ? '' : 's'}</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Average</span>
        <strong>${Number(weakness.average_score) || 0}<small>/100</small></strong>
        <span class="stat-foot">across all attempts</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Best</span>
        <strong>${Number(weakness.best_score) || 0}<small>/100</small></strong>
        <span class="stat-foot">personal best</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Attempts</span>
        <strong>${weakness.attempts}</strong>
        <span class="stat-foot">${trendMarkup(weakness.trend)}</span>
      </div>
    </div>

    <div class="dash-grid">
      <section class="dash-card">
        <h3>Score over time</h3>
        <p>Most recent ${scores.length} attempt${scores.length === 1 ? '' : 's'} — higher is better.</p>
        ${
          scores.length
            ? `<div class="sparkline-wrap"><div class="sparkline">
                ${scores
                  .map(
                    (entry) => `
                  <div class="spark-col" title="${escapeHtml(shortDate(entry.at))}: ${Number(entry.score) || 0}/100">
                    <div class="spark-bar" style="height:${Math.max(4, Number(entry.score) || 0)}%"></div>
                    <span>${escapeHtml(shortDate(entry.at))}</span>
                  </div>`
                  )
                  .join('')}
              </div></div>`
            : '<p class="tiny">No attempts recorded yet.</p>'
        }
      </section>

      <section class="dash-card">
        <h3>Recurring issues</h3>
        <p>Patterns worth fixing first.</p>
        ${
          issues.length
            ? `<div class="issue-list">${issues
                .map(
                  (issue) => `
                <div class="issue-row">
                  <span class="issue-name" title="${escapeHtml(issue.message)}">${escapeHtml(ISSUE_LABELS[issue.code] || titleCase(issue.code))}</span>
                  <span class="issue-count">${issue.count}×</span>
                  <span class="issue-track"><span class="issue-fill" style="width:${Math.round((issue.count / maxCount) * 100)}%"></span></span>
                </div>`
                )
                .join('')}</div>`
            : '<p class="tiny">No recurring issues yet. Keep practising.</p>'
        }
      </section>
    </div>

    <div class="dash-grid" style="margin-top:12px">
      <section class="dash-card">
        <h3>Latest attempt</h3>
        <p>${latest?.score || 0}/100 · ${latest?.word_count || 0} words · ${escapeHtml(shortDate(latest?.created_at))}</p>
        ${
          latestIssues.length
            ? `<div class="issue-list">${latestIssues
                .map(
                  (issue) => `
                <div class="issue-row">
                  <span class="issue-name">${escapeHtml(issue.message)}</span>
                  <span class="issue-count">${escapeHtml(issue.code)}</span>
                </div>`
                )
                .join('')}</div>`
            : '<p class="tiny">No issues detected — strong answer.</p>'
        }
      </section>

      <section class="dash-card">
        <h3>Recent attempts</h3>
        <p>Newest first.</p>
        <div class="recent-list">
          ${(weakness.recent || [])
            .slice(0, 6)
            .map(
              (attempt) => `
            <div class="recent-row">
              <span>${escapeHtml(shortDate(attempt.created_at))}</span>
              <strong>${Number(attempt.score) || 0}/100 · ${Number(attempt.word_count) || 0}w</strong>
            </div>`
            )
            .join('') || '<p class="tiny">No attempts yet.</p>'}
        </div>
      </section>
    </div>

    <div class="dash-cta">
      <p>The fastest improvement comes from one more rep. Paste a real answer and get line-level feedback.</p>
      <button class="btn btn-primary btn-sm" type="button" data-prompt="Give me feedback on my answer: We worked on a project and did a lot of things. It was kind of hard but we made changes and it got better.">Analyse an answer</button>
    </div>`;
}

async function loadWeakness() {
  try {
    state.weakness = await api('/weakness/summary');
    renderWeakness();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
  }
}

/* ============================================================
   Consent, settings and BYOK
   ============================================================ */

function showConsent() {
  dom.consentModal.hidden = false;
  document.body.classList.add('modal-visible');
}

function hideConsent() {
  dom.consentModal.hidden = true;
  if (dom.settingsModal.hidden) document.body.classList.remove('modal-visible');
}

async function acceptConsent() {
  try {
    const data = await api('/auth/consent', { method: 'POST', body: { accept_privacy: true } });
    state.user = data.user;
    hideConsent();
    showToast('Privacy notice accepted. You are ready to go.');
    void loadStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  }
}

function openSettings() {
  if (!state.user) return;
  dom.settingsModal.hidden = false;
  document.body.classList.add('modal-visible');
  dom.byokList.innerHTML = '<div class="resume-progress"><span class="spinner"></span><span>Loading settings…</span></div>';
  dom.deleteAccountPassword.value = '';
  api('/settings')
    .then((data) => {
      state.byok = data.byok;
      renderByok(data.byok);
    })
    .catch((error) => {
      if (error instanceof ApiError && error.status === 401) sessionExpired();
      else dom.byokList.innerHTML = `<p class="tiny">${escapeHtml(errorText(error))}</p>`;
    });
}

function closeSettings() {
  dom.settingsModal.hidden = true;
  if (dom.consentModal.hidden) document.body.classList.remove('modal-visible');
}

function renderByok(byok) {
  if (!byok?.enabled) {
    dom.byokList.innerHTML = `
      <p class="tiny">Personal keys are disabled on this server because <code>ENCRYPTION_KEY</code> is not set. The shared free provider chain still works.</p>`;
    return;
  }

  const providers = byok.providers || [];
  if (!providers.length) {
    dom.byokList.innerHTML = '<p class="tiny">No BYOK-capable providers are configured.</p>';
    return;
  }

  dom.byokList.innerHTML = providers
    .map(
      (provider) => `
      <div class="byok-row">
        <div class="byok-info">
          <div class="byok-title">
            <strong>${escapeHtml(provider.label)}</strong>
            <span class="badge${provider.configured ? ' is-on' : ''}">${provider.configured ? 'Key saved' : 'No key'}</span>
          </div>
          <span class="tiny">${escapeHtml(provider.model || '')}${provider.free_tier ? ` · ${escapeHtml(provider.free_tier)}` : ''}</span>
          ${provider.key_url ? `<a class="tiny" href="${escapeHtml(provider.key_url)}" target="_blank" rel="noopener">Get a key ↗</a>` : ''}
        </div>
        <div class="byok-controls">
          <input type="password" data-byok-input="${escapeHtml(provider.name)}" placeholder="${provider.configured ? 'Replace key…' : 'Paste API key…'}" autocomplete="off" spellcheck="false" />
          <button class="btn btn-ghost btn-xs" type="button" data-byok-save="${escapeHtml(provider.name)}">Save</button>
          ${
            provider.configured
              ? `<button class="btn btn-ghost btn-xs" type="button" data-byok-delete="${escapeHtml(provider.name)}">Remove</button>`
              : ''
          }
        </div>
      </div>`
    )
    .join('');
}

async function saveByokKey(provider) {
  const input = dom.byokList.querySelector(`[data-byok-input="${provider}"]`);
  const apiKey = input?.value.trim();
  if (!apiKey) {
    showToast('Paste an API key first.', { error: true });
    return;
  }
  try {
    const data = await api('/settings/keys', {
      method: 'POST',
      body: { provider, api_key: apiKey }
    });
    state.byok = { enabled: true, providers: data.providers };
    renderByok(state.byok);
    showToast(`${providerLabel(provider)} key saved. It will never be shown again.`);
    void loadStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  }
}

async function removeByokKey(provider) {
  if (!window.confirm(`Remove your saved ${providerLabel(provider)} key?`)) return;
  try {
    const data = await api(`/settings/keys/${encodeURIComponent(provider)}`, { method: 'DELETE' });
    state.byok = { enabled: true, providers: data.providers };
    renderByok(state.byok);
    showToast(`${providerLabel(provider)} key removed.`);
    void loadStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  }
}

async function clearHistoryFromSettings() {
  if (!window.confirm('Delete all chat messages? Your resume and study plans will stay.')) return;
  try {
    await api('/history', { method: 'DELETE' });
    state.messages = [];
    renderMessages();
    resetTrace();
    showToast('Chat history deleted.');
    void loadStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    else showToast(errorText(error), { error: true });
  }
}

async function deleteAccount() {
  const password = dom.deleteAccountPassword.value;
  if (!password) {
    showToast('Enter your password to confirm account deletion.', { error: true });
    return;
  }
  if (
    !window.confirm(
      'Delete your account, resume, chats, plans and weakness history? This cannot be undone.'
    )
  ) {
    return;
  }
  dom.deleteAccountButton.disabled = true;
  try {
    await api('/auth/account', { method: 'DELETE', body: { password } });
    clearToken();
    state.user = null;
    state.resume = null;
    state.messages = [];
    state.plan = null;
    state.weakness = null;
    state.status = null;
    state.quota = null;
    state.trace = [];
    state.traceSwitches = [];
    closeSettings();
    renderMessages();
    renderResume();
    resetTrace();
    showAuth();
    showToast('Your account and data were deleted.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showToast('Password is incorrect.', { error: true });
    } else {
      showToast(errorText(error), { error: true });
    }
  } finally {
    dom.deleteAccountButton.disabled = false;
  }
}

/* ============================================================
   Views and history
   ============================================================ */

function switchView(view) {
  if (!VIEW_META[view]) return;
  state.view = view;

  document.querySelectorAll('.nav-item').forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });

  dom.viewEyebrow.textContent = VIEW_META[view].eyebrow;
  dom.viewTitle.textContent = VIEW_META[view].title;
  dom.chatView.hidden = view !== 'chat';
  dom.planView.hidden = view !== 'plan';
  dom.weaknessView.hidden = view !== 'weakness';
  closeSidebar();

  if (view === 'plan') {
    renderPlan();
    void loadPlan();
  } else if (view === 'weakness') {
    renderWeakness();
    void loadWeakness();
  } else {
    scrollToBottom(true);
  }
}

async function loadHistory() {
  try {
    const data = await api('/history');
    state.messages = (data.messages || []).map((message) => ({
      role: message.role,
      content: message.content,
      meta: message.meta,
      created_at: message.created_at
    }));
    renderMessages();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
  }
}

async function startNewChat() {
  if (state.streaming) {
    showToast('Wait for the current answer to finish.');
    return;
  }
  if (state.messages.length && !window.confirm('Clear this conversation and start a new one?')) {
    return;
  }
  try {
    await api('/history', { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      sessionExpired();
      return;
    }
  }
  state.messages = [];
  renderMessages();
  resetTrace();
  switchView('chat');
  showToast('New conversation started.');
  dom.input.focus();
}

/* ============================================================
   Overlays
   ============================================================ */

function openSidebar() {
  document.body.classList.add('sidebar-visible');
  dom.sidebarScrim.hidden = false;
}

function closeSidebar() {
  document.body.classList.remove('sidebar-visible');
  dom.sidebarScrim.hidden = true;
}

/* ============================================================
   Event wiring
   ============================================================ */

function bindEvents() {
  document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
    tab.addEventListener('click', () => setAuthMode(tab.dataset.authTab));
  });
  dom.authForm.addEventListener('submit', handleAuthSubmit);
  dom.demoButton.addEventListener('click', demoLogin);
  dom.logoutButton.addEventListener('click', logout);
  dom.settingsButton.addEventListener('click', openSettings);
  dom.privacyLink.addEventListener('click', () => {
    window.open('/privacy.html', '_blank', 'noopener');
  });
  dom.stopButton.addEventListener('click', stopGeneration);

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => switchView(button.dataset.view));
  });

  dom.menuToggle.addEventListener('click', openSidebar);
  dom.sidebarClose.addEventListener('click', closeSidebar);
  dom.sidebarScrim.addEventListener('click', closeSidebar);

  dom.traceToggle.addEventListener('click', () => setTraceVisible());
  dom.traceScrim.addEventListener('click', () => setTraceVisible(false));
  dom.traceClear.addEventListener('click', () => {
    resetTrace();
    showToast('Tool trace cleared.');
  });

  dom.consentAccept.addEventListener('click', acceptConsent);
  dom.consentDecline.addEventListener('click', logout);
  dom.settingsClose.addEventListener('click', closeSettings);
  dom.settingsModal.addEventListener('click', (event) => {
    if (event.target === dom.settingsModal) closeSettings();
  });
  dom.byokList.addEventListener('click', (event) => {
    const save = event.target.closest('[data-byok-save]');
    if (save) {
      void saveByokKey(save.dataset.byokSave);
      return;
    }
    const remove = event.target.closest('[data-byok-delete]');
    if (remove) void removeByokKey(remove.dataset.byokDelete);
  });
  dom.settingsClearHistory.addEventListener('click', clearHistoryFromSettings);
  dom.deleteAccountButton.addEventListener('click', deleteAccount);

  dom.newChat.addEventListener('click', startNewChat);
  dom.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = dom.input.value;
    if (!value.trim() || state.streaming) return;
    dom.input.value = '';
    resizeComposer();
    void sendMessage(value);
  });

  dom.input.addEventListener('input', resizeComposer);
  dom.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      dom.composer.requestSubmit();
    }
  });

  dom.messages.addEventListener('scroll', () => {
    state.autoScroll = isNearBottom();
  });

  document.addEventListener('click', (event) => {
    const prompt = event.target.closest('[data-prompt]');
    if (!prompt) return;
    event.preventDefault();
    void sendMessage(prompt.dataset.prompt);
  });

  dom.resumeInput.addEventListener('change', () => {
    const file = dom.resumeInput.files?.[0];
    if (file) handleResumeFile(file);
  });

  dom.resumeContent.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'browse' || action === 'replace') dom.resumeInput.click();
    if (action === 'remove') void deleteResume();
  });

  ['dragenter', 'dragover'].forEach((type) => {
    dom.resumeContent.addEventListener(type, (event) => {
      event.preventDefault();
      dom.resumeContent.querySelector('.dropzone')?.classList.add('is-dragging');
    });
  });
  ['dragleave', 'dragend'].forEach((type) => {
    dom.resumeContent.addEventListener(type, () => {
      dom.resumeContent.querySelector('.dropzone')?.classList.remove('is-dragging');
    });
  });
  dom.resumeContent.addEventListener('drop', (event) => {
    event.preventDefault();
    dom.resumeContent.querySelector('.dropzone')?.classList.remove('is-dragging');
    const file = event.dataTransfer?.files?.[0];
    if (file) handleResumeFile(file);
  });

  dom.planContent.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-item-id]');
    if (!input) return;
    void togglePlanItem(input.dataset.itemId, input.checked);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeSidebar();
      setTraceVisible(false);
      closeSettings();
      if (!dom.consentModal.hidden) {
        // Consent is mandatory before chat; Escape leaves it visible.
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (!dom.appView.hidden) dom.input.focus();
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 960) closeSidebar();
    if (window.innerWidth > 1200) setTraceVisible(false);
  });
}

/* ============================================================
   Boot
   ============================================================ */

async function init() {
  bindEvents();
  setAuthMode('login');
  updateComposer();
  await loadHealth();

  if (!getToken()) {
    showAuth();
    return;
  }

  try {
    const data = await api('/auth/me');
    state.user = data.user;
    state.resume = data.resume ? { ...data.resume } : null;
    await enterApp();
  } catch {
    clearToken();
    showAuth();
  }
}

void init();
