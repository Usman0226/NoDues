import mongoose from 'mongoose';
import nodemailer from 'nodemailer';
import logger from '../utils/logger.js';
import EmailLog from '../models/EmailLog.js';
import EmailQuota from '../models/EmailQuota.js';
import EmailOutbox from '../models/EmailOutbox.js';
import EmailProviderState from '../models/EmailProviderState.js';
import brevoConfig, {
  isPlaceholderSecret,
  isPlaceholderEmail,
  extractEnvSlotNumbers,
} from '../config/brevo.js';
import cache from '../config/cache.js';

const DEFAULT_DAILY_LIMIT = 300;
const CONNECTIVITY_TIMEOUT_MS = 8000;
const SEND_TIMEOUT_MS = 10000;
const LAST_DIAG_CACHE_KEY = 'email:diag:last_snapshot';
const LAST_DIAG_TTL_SEC = 300;
const CIRCUIT_HARD_AUTH_COOLDOWN_MS = 15 * 60 * 1000;
const CIRCUIT_TRANSIENT_COOLDOWN_MS = 60 * 1000;
const CIRCUIT_TRANSIENT_THRESHOLD = 3;
const OUTBOX_RETRY_BASE_MS = 15 * 1000;

let _transporters = new Map();
let _accounts = [];
let _accountsSignature = '';

const getSmtpLimit = () => parseInt(process.env.SMTP_DAILY_LIMIT, 10) || DEFAULT_DAILY_LIMIT;
const getBrevoLimit = () =>
  parseInt(process.env.BREVO_DAILY_LIMIT, 10) || getSmtpLimit();

/**
 * Masks an email address for safe UI/API display without exposing full local parts.
 */
export const maskEmail = (email) => {
  if (!email || typeof email !== 'string') return 'Not configured';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '***';

  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  if (local.length <= 2) return `${local[0]}***@${domain}`;
  if (local.length <= 4) return `${local.slice(0, 1)}***${local.slice(-1)}@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-2)}@${domain}`;
};

/**
 * Formats a human-readable account label from an EmailLog accountIndex & provider.
 */
export const formatAccountLabel = (accountIndex, provider) => {
  if (provider === 'NONE') return 'System (No Active Account)';
  if (typeof accountIndex === 'number' && accountIndex < 0) {
    return `Brevo API ${Math.abs(accountIndex)}`;
  }
  if (typeof accountIndex === 'number' && accountIndex >= 0) {
    return `SMTP Account ${accountIndex + 1}`;
  }
  return 'Unknown Account';
};

const readQuotaCount = (usage, key) => {
  if (!usage) return 0;
  if (usage instanceof Map) return Number(usage.get(String(key))) || 0;
  return Number(usage[String(key)]) || 0;
};

const discoverSmtpAccounts = () => {
  const accounts = [];
  const seenSmtpKeys = new Set();
  const slots = extractEnvSlotNumbers(/^SMTP_USER(?:_(\d+))?$/);

  for (const slot of slots) {
    const rawUser = slot === 1 ? process.env.SMTP_USER : process.env[`SMTP_USER_${slot}`];
    const pass = slot === 1 ? process.env.SMTP_PASS : process.env[`SMTP_PASS_${slot}`];
    const user = rawUser?.trim();
    if (!user || !pass || isPlaceholderSecret(pass) || isPlaceholderEmail(user)) {
      continue;
    }

    const host =
      (slot === 1 ? process.env.SMTP_HOST : process.env[`SMTP_HOST_${slot}`] || process.env.SMTP_HOST) ||
      'smtp.gmail.com';
    const port =
      Number.parseInt(
        slot === 1
          ? process.env.SMTP_PORT
          : process.env[`SMTP_PORT_${slot}`] || process.env.SMTP_PORT,
        10
      ) || 587;

    const dedupeKey = `${host.trim().toLowerCase()}:${port}:${user.toLowerCase()}`;
    if (seenSmtpKeys.has(dedupeKey)) {
      logger.warn('Duplicate SMTP account detected and skipped', { slot, host, port });
      continue;
    }
    seenSmtpKeys.add(dedupeKey);

    const from =
      (slot === 1
        ? process.env.SMTP_FROM || `No-Due Portal <${user}>`
        : process.env[`SMTP_FROM_${slot}`] || process.env.SMTP_FROM || `No-Due Failover ${slot} <${user}>`);

    accounts.push({
      slot,
      id: `smtp_${slot}`,
      accountIndex: slot - 1,
      user,
      pass,
      host: host.trim(),
      port,
      from,
    });
  }

  const signature = JSON.stringify(
    accounts.map((a) => `${a.slot}:${a.user}:${a.host}:${a.port}:${a.pass}`)
  );
  if (signature !== _accountsSignature) {
    _transporters.forEach((t) => {
      if (t && typeof t.close === 'function') {
        try { t.close(); } catch { /* ignore close error */ }
      }
    });
    _transporters = new Map();
    _accountsSignature = signature;
  }

  _accounts = accounts;
  return accounts;
};

const getTransporter = (slot) => {
  if (!_transporters.has(slot)) {
    const acc = _accounts.find((a) => a.slot === slot);
    if (!acc) return null;

    _transporters.set(
      slot,
      nodemailer.createTransport({
        host: acc.host,
        port: acc.port,
        secure: acc.port === 465,
        pool: true,
        maxConnections: 5,
        connectionTimeout: CONNECTIVITY_TIMEOUT_MS,
        greetingTimeout: CONNECTIVITY_TIMEOUT_MS,
        socketTimeout: SEND_TIMEOUT_MS,
        auth: {
          user: acc.user,
          pass: acc.pass,
        },
        tls: {
          rejectUnauthorized: false,
        },
      })
    );
  }
  return _transporters.get(slot);
};

const getTodayKey = () => new Date().toISOString().split('T')[0];

const isDbConnected = () => mongoose.connection.readyState === 1;

const getOrCreateTodayQuota = async () => {
  const today = getTodayKey();
  try {
    return await EmailQuota.findOneAndUpdate(
      { date: today },
      { $setOnInsert: { usage: {} } },
      { upsert: true, returnDocument: 'after', lean: true }
    );
  } catch (err) {
    if (err?.code === 11000) {
      return EmailQuota.findOne({ date: today }).lean();
    }
    throw err;
  }
};

const reserveQuotaSlot = async (accountIndex, limit) => {
  if (!isDbConnected()) return true;
  try {
    await getOrCreateTodayQuota();
    const today = getTodayKey();
    const key = `usage.${accountIndex}`;
    const updated = await EmailQuota.findOneAndUpdate(
      {
        date: today,
        $or: [{ [key]: { $exists: false } }, { [key]: { $lt: limit } }],
      },
      {
        $inc: { [key]: 1 },
        $set: { lastUpdated: new Date() },
      },
      { returnDocument: 'after', lean: true }
    );
    return Boolean(updated);
  } catch (err) {
    logger.warn('Atomic quota reservation failed, failing open for delivery:', {
      accountIndex,
      error: err.message,
    });
    return true;
  }
};

const releaseQuotaSlot = async (accountIndex) => {
  if (!isDbConnected()) return;
  try {
    const today = getTodayKey();
    const key = `usage.${accountIndex}`;
    await EmailQuota.findOneAndUpdate(
      { date: today, [key]: { $gt: 0 } },
      {
        $inc: { [key]: -1 },
        $set: { lastUpdated: new Date() },
      },
      { returnDocument: 'after', lean: true }
    );
  } catch (err) {
    logger.warn('Failed to release reserved email quota slot:', {
      accountIndex,
      error: err.message,
    });
  }
};

export const isHardAuthError = (code, message) => {
  const text = `${code || ''} ${message || ''}`.toLowerCase();
  return (
    text.includes('http_401') ||
    text.includes('http_403') ||
    text.includes('unauthorized') ||
    text.includes('api key is not enabled') ||
    text.includes('key not found') ||
    text.includes('eauth') ||
    text.includes('535') ||
    text.includes('invalid login') ||
    text.includes('authentication failed')
  );
};

const recordProviderSuccess = async ({ accountId, provider, latencyMs, meta = {} }) => {
  if (!isDbConnected() || !accountId) return;
  try {
    const setFields = {
      provider,
      circuitState: 'CLOSED',
      consecutiveFailures: 0,
      openUntil: null,
      lastStatus: 'connected',
      lastCheckedAt: new Date(),
      lastLatencyMs: latencyMs ?? null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
    if (meta.plan !== undefined) setFields.plan = meta.plan;
    if (meta.credits !== undefined) setFields.credits = meta.credits;
    if (meta.user !== undefined) setFields.user = meta.user;

    await EmailProviderState.findOneAndUpdate(
      { accountId },
      { $set: setFields },
      { upsert: true, returnDocument: 'after', lean: true }
    );
  } catch (err) {
    logger.warn('Failed to persist EmailProviderState success:', {
      accountId,
      error: err.message,
    });
  }
};

const recordProviderFailure = async ({ accountId, provider, code, message, latencyMs, user }) => {
  if (!isDbConnected() || !accountId) return;
  try {
    const existing = await EmailProviderState.findOne({ accountId }).lean();
    const nextFailures = (existing?.consecutiveFailures || 0) + 1;
    const hardAuth = isHardAuthError(code, message);
    const shouldTrip =
      hardAuth || nextFailures >= CIRCUIT_TRANSIENT_THRESHOLD || existing?.circuitState === 'HALF_OPEN';
    const cooldownMs = hardAuth ? CIRCUIT_HARD_AUTH_COOLDOWN_MS : CIRCUIT_TRANSIENT_COOLDOWN_MS;
    const circuitState = shouldTrip ? 'OPEN' : 'CLOSED';
    const openUntil = shouldTrip ? new Date(Date.now() + cooldownMs) : null;

    const setFields = {
      provider,
      circuitState,
      consecutiveFailures: nextFailures,
      openUntil,
      lastStatus: 'error',
      lastCheckedAt: new Date(),
      lastLatencyMs: latencyMs ?? null,
      lastErrorCode: code || null,
      lastErrorMessage: message || null,
    };
    if (user !== undefined) setFields.user = user;

    await EmailProviderState.findOneAndUpdate(
      { accountId },
      { $set: setFields },
      { upsert: true, returnDocument: 'after', lean: true }
    );

    if (shouldTrip) {
      logger.warn('Email provider circuit breaker tripped OPEN', {
        action: 'email_circuit_open',
        resource_id: accountId,
        provider,
        hardAuth,
        consecutiveFailures: nextFailures,
        openUntil: openUntil.toISOString(),
        error_code: code || 'PROVIDER_ERROR',
      });
    }
  } catch (err) {
    logger.warn('Failed to persist EmailProviderState failure:', {
      accountId,
      error: err.message,
    });
  }
};

const resolveEffectiveCircuitState = (doc, nowMs = Date.now()) => {
  if (!doc) return 'CLOSED';
  if (doc.circuitState === 'OPEN') {
    const openUntilMs = doc.openUntil ? new Date(doc.openUntil).getTime() : 0;
    if (openUntilMs <= nowMs) return 'HALF_OPEN';
    return 'OPEN';
  }
  return doc.circuitState || 'CLOSED';
};

export const getProviderStatesMap = async () => {
  if (!isDbConnected()) return {};
  try {
    const activeIds = [
      ...brevoConfig.accounts.map((a) => `brevo_${a.slot || 1}`),
      ...discoverSmtpAccounts().map((a) => `smtp_${a.slot || 1}`),
    ];
    if (activeIds.length === 0) return {};

    const docs = await EmailProviderState.find({ accountId: { $in: activeIds } }).lean();
    const nowMs = Date.now();
    const map = {};
    for (const doc of docs) {
      map[doc.accountId] = {
        ...doc,
        effectiveCircuitState: resolveEffectiveCircuitState(doc, nowMs),
      };
    }
    return map;
  } catch (err) {
    logger.warn('Failed to read EmailProviderState map:', { error: err.message });
    return {};
  }
};

/**
 * Returns unified status descriptors for all configured email accounts (Brevo API + SMTP).
 */
export const getConfiguredAccountsStatus = (quotaUsage = {}) => {
  const brevoAccounts = brevoConfig.accounts;
  const smtpAccounts = discoverSmtpAccounts();
  const brevoLimit = getBrevoLimit();
  const smtpLimit = getSmtpLimit();

  const list = [];

  brevoAccounts.forEach((acc) => {
    const slot = acc.slot || 1;
    const accountIndex = -slot;
    const sent = readQuotaCount(quotaUsage, accountIndex);
    list.push({
      id: `brevo_${slot}`,
      index: accountIndex,
      accountIndex,
      priority: list.length + 1,
      provider: 'BREVO_API',
      label: `Brevo API ${slot}`,
      user: maskEmail(acc.sender?.email),
      senderName: acc.sender?.name || 'No-Due Portal',
      sent,
      limit: brevoLimit,
      remaining: Math.max(0, brevoLimit - sent),
      exhausted: sent >= brevoLimit,
    });
  });

  smtpAccounts.forEach((acc) => {
    const slot = acc.slot || 1;
    const accountIndex = slot - 1;
    const sent = readQuotaCount(quotaUsage, accountIndex);
    list.push({
      id: `smtp_${slot}`,
      index: accountIndex,
      accountIndex,
      priority: list.length + 1,
      provider: 'SMTP',
      label: `SMTP Account ${slot}`,
      user: maskEmail(acc.user),
      host: acc.host,
      port: acc.port,
      secure: acc.port === 465,
      sent,
      limit: smtpLimit,
      remaining: Math.max(0, smtpLimit - sent),
      exhausted: sent >= smtpLimit,
    });
  });

  return list;
};

const safeParseJson = async (response) => {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 200) };
  }
};

const sendViaBrevo = async (mailOptions, slot = 1) => {
  const accounts = brevoConfig.accounts;
  const account = accounts.find((a) => (a.slot || 1) === slot);
  if (!account) {
    throw new Error(`No Brevo API configuration found for account slot ${slot}`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);

  try {
    const response = await fetch(brevoConfig.apiUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': account.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sender: mailOptions.sender || account.sender,
        to: Array.isArray(mailOptions.to)
          ? mailOptions.to.map((item) => (typeof item === 'string' ? { email: item } : item))
          : [{ email: mailOptions.to }],
        subject: mailOptions.subject,
        htmlContent: mailOptions.html,
      }),
      signal: controller.signal,
    });

    const data = await safeParseJson(response);
    if (!response.ok) {
      const err = new Error(data.message || `Brevo API Error: HTTP ${response.status}`);
      err.code = data.code || `HTTP_${response.status}`;
      throw err;
    }
    return { success: true, messageId: data.messageId || null };
  } catch (error) {
    if (error.name === 'AbortError') {
      const timeoutErr = new Error(`Brevo API request timed out after ${SEND_TIMEOUT_MS}ms`);
      timeoutErr.code = 'ETIMEDOUT';
      throw timeoutErr;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
};

const writeEmailLog = async (logData) => {
  try {
    await EmailLog.create(logData);
  } catch (err) {
    logger.error('Failed to write email log to database:', { error: err.message });
  }
};

const verifyWithTimeout = (transporter, timeoutMs = CONNECTIVITY_TIMEOUT_MS) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`SMTP handshake timed out after ${timeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);

    transporter
      .verify()
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });

const checkBrevoAccount = async (account) => {
  const startedAt = Date.now();
  const slot = account.slot || 1;
  const id = `brevo_${slot}`;
  const label = `Brevo API ${slot}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CONNECTIVITY_TIMEOUT_MS);

  try {
    const resp = await fetch(brevoConfig.accountInfoUrl, {
      headers: { 'api-key': account.apiKey, accept: 'application/json' },
      signal: controller.signal,
    });
    const data = await safeParseJson(resp);
    const latencyMs = Date.now() - startedAt;

    if (resp.ok) {
      const activePlan = Array.isArray(data.plan) ? data.plan[0] : data.plan;
      return {
        id,
        index: id,
        accountIndex: -slot,
        label,
        provider: 'BREVO_API',
        type: 'BREVO_API',
        user: maskEmail(data.email || account.sender?.email),
        status: 'connected',
        latencyMs,
        plan: activePlan?.type || null,
        credits: activePlan?.credits ?? null,
        checkedAt: new Date().toISOString(),
      };
    }

    return {
      id,
      index: id,
      accountIndex: -slot,
      label,
      provider: 'BREVO_API',
      type: 'BREVO_API',
      user: maskEmail(account.sender?.email),
      status: 'error',
      latencyMs,
      code: data.code || `HTTP_${resp.status}`,
      error: data.message || `Brevo authentication failed (HTTP ${resp.status})`,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const isTimeout = err.name === 'AbortError';
    return {
      id,
      index: id,
      accountIndex: -slot,
      label,
      provider: 'BREVO_API',
      type: 'BREVO_API',
      user: maskEmail(account.sender?.email),
      status: 'error',
      latencyMs,
      code: isTimeout ? 'ETIMEDOUT' : err.code || 'NETWORK_ERROR',
      error: isTimeout
        ? `Brevo API connection timed out after ${CONNECTIVITY_TIMEOUT_MS}ms`
        : err.message,
      checkedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timeoutId);
  }
};

const checkSmtpAccount = async (acc) => {
  const startedAt = Date.now();
  const slot = acc.slot || 1;
  const id = `smtp_${slot}`;
  const label = `SMTP Account ${slot}`;
  const transporter = getTransporter(slot);

  if (!transporter) {
    return {
      id,
      index: slot - 1,
      accountIndex: slot - 1,
      label,
      provider: 'SMTP',
      type: 'SMTP',
      user: maskEmail(acc.user),
      host: acc.host,
      port: acc.port,
      status: 'error',
      latencyMs: Date.now() - startedAt,
      code: 'TRANSPORTER_MISSING',
      error: 'SMTP transporter could not be initialized',
      checkedAt: new Date().toISOString(),
    };
  }

  try {
    await verifyWithTimeout(transporter, CONNECTIVITY_TIMEOUT_MS);
    return {
      id,
      index: slot - 1,
      accountIndex: slot - 1,
      label,
      provider: 'SMTP',
      type: 'SMTP',
      user: maskEmail(acc.user),
      host: acc.host,
      port: acc.port,
      status: 'connected',
      latencyMs: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      id,
      index: slot - 1,
      accountIndex: slot - 1,
      label,
      provider: 'SMTP',
      type: 'SMTP',
      user: maskEmail(acc.user),
      host: acc.host,
      port: acc.port,
      status: 'error',
      latencyMs: Date.now() - startedAt,
      code: err.code || 'SMTP_ERROR',
      error: err.message,
      checkedAt: new Date().toISOString(),
    };
  }
};

/**
 * Runs live connectivity verification across all configured Brevo API and SMTP accounts
 * (or a single account if `accountId` is provided) with bounded timeouts.
 */
export const testConnection = async ({ accountId } = {}) => {
  const brevoAccounts = brevoConfig.accounts;
  const smtpAccounts = discoverSmtpAccounts();
  const tasks = [];

  brevoAccounts.forEach((account) => {
    const id = `brevo_${account.slot || 1}`;
    if (!accountId || accountId === id) {
      tasks.push(checkBrevoAccount(account));
    }
  });

  smtpAccounts.forEach((acc) => {
    const id = `smtp_${acc.slot || 1}`;
    if (!accountId || accountId === id) {
      tasks.push(checkSmtpAccount(acc));
    }
  });

  const results = await Promise.all(tasks);
  const testedAt = new Date().toISOString();

  await Promise.all(
    results.map((item) =>
      item.status === 'connected'
        ? recordProviderSuccess({
            accountId: item.id,
            provider: item.provider,
            latencyMs: item.latencyMs,
            meta: {
              plan: item.plan ?? null,
              credits: item.credits ?? null,
              user: item.user ?? null,
            },
          })
        : recordProviderFailure({
            accountId: item.id,
            provider: item.provider,
            code: item.code,
            message: item.error,
            latencyMs: item.latencyMs,
            user: item.user ?? null,
          })
    )
  );

  if (!accountId) {
    cache.set(LAST_DIAG_CACHE_KEY, { testedAt, results }, LAST_DIAG_TTL_SEC);
  } else if (results.length === 1) {
    const existing = cache.get(LAST_DIAG_CACHE_KEY);
    const updatedMap = new Map();
    if (existing && Array.isArray(existing.results)) {
      for (const item of existing.results) {
        if (item?.id) updatedMap.set(item.id, item);
      }
    }
    updatedMap.set(accountId, results[0]);
    cache.set(
      LAST_DIAG_CACHE_KEY,
      { testedAt, results: Array.from(updatedMap.values()) },
      LAST_DIAG_TTL_SEC
    );
  }

  return results;
};

export const getLastConnectivitySnapshot = () => {
  const cached = cache.get(LAST_DIAG_CACHE_KEY);
  if (!cached || !Array.isArray(cached.results)) return null;

  const activeIds = new Set([
    ...brevoConfig.accounts.map((a) => `brevo_${a.slot || 1}`),
    ...discoverSmtpAccounts().map((a) => `smtp_${a.slot || 1}`),
  ]);

  const seen = new Set();
  const filtered = [];
  for (const item of cached.results) {
    if (!item?.id || !activeIds.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    filtered.push(item);
  }

  if (filtered.length === 0) return null;
  return {
    testedAt: cached.testedAt,
    results: filtered,
  };
};

export const getEffectiveConnectivitySnapshot = async () => {
  const memSnapshot = getLastConnectivitySnapshot();
  const statesMap = await getProviderStatesMap();
  const stateValues = Object.values(statesMap);

  if (memSnapshot) {
    return {
      testedAt: memSnapshot.testedAt,
      results: memSnapshot.results.map((item) => {
        const persisted = statesMap[item.id];
        return persisted
          ? {
              ...item,
              circuitState: persisted.effectiveCircuitState,
              openUntil: persisted.openUntil,
              consecutiveFailures: persisted.consecutiveFailures,
            }
          : item;
      }),
    };
  }

  const testedStates = stateValues.filter((s) => s.lastCheckedAt && s.lastStatus !== 'untested');
  if (testedStates.length === 0) return null;

  let latestCheckedAt = 0;
  const results = testedStates.map((s) => {
    const checkedMs = new Date(s.lastCheckedAt).getTime();
    if (checkedMs > latestCheckedAt) latestCheckedAt = checkedMs;
    return {
      id: s.accountId,
      provider: s.provider,
      type: s.provider,
      user: s.user || null,
      status: s.lastStatus,
      latencyMs: s.lastLatencyMs,
      code: s.lastErrorCode || undefined,
      error: s.lastErrorMessage || undefined,
      plan: s.plan ?? null,
      credits: s.credits ?? null,
      checkedAt: new Date(s.lastCheckedAt).toISOString(),
      circuitState: s.effectiveCircuitState,
      openUntil: s.openUntil,
      consecutiveFailures: s.consecutiveFailures,
    };
  });

  return {
    testedAt: new Date(latestCheckedAt).toISOString(),
    results,
  };
};

const getEligibleAccountIndices = async () => {
  const brevoAccounts = brevoConfig.accounts;
  const smtpAccounts = discoverSmtpAccounts();
  const brevoLimit = getBrevoLimit();
  const smtpLimit = getSmtpLimit();

  let quota = null;
  try {
    quota = await getOrCreateTodayQuota();
  } catch (err) {
    logger.error('getEligibleAccountIndices failed (DB issue), defaulting to unthrottled order:', {
      error: err.message,
    });
  }

  const eligibleBrevo = [];
  for (const acc of brevoAccounts) {
    const slot = acc.slot || 1;
    const sent = readQuotaCount(quota?.usage, (-slot).toString());
    if (sent < brevoLimit) eligibleBrevo.push(slot);
  }

  const eligibleSmtp = [];
  for (const acc of smtpAccounts) {
    const slot = acc.slot || 1;
    const sent = readQuotaCount(quota?.usage, (slot - 1).toString());
    if (sent < smtpLimit) eligibleSmtp.push(slot);
  }

  return {
    eligibleBrevo,
    eligibleSmtp,
    hasConfiguredAccounts: brevoAccounts.length > 0 || smtpAccounts.length > 0,
  };
};

const attemptBrevoDelivery = async (brevoSlot, { to, subject, html, role, triggeredBy }) => {
  const accountIndex = -brevoSlot;
  const accountId = `brevo_${brevoSlot}`;
  const accountLabel = formatAccountLabel(accountIndex, 'BREVO_API');
  const recipientStr = Array.isArray(to) ? to.map((t) => t.email || t).join(', ') : to;
  const limit = getBrevoLimit();

  const reserved = await reserveQuotaSlot(accountIndex, limit);
  if (!reserved) {
    const quotaErr = new Error(`Daily quota limit (${limit}) reached for ${accountLabel}`);
    quotaErr.code = 'EMAIL_QUOTA_EXHAUSTED';
    return { ok: false, quotaSkipped: true, accountId, provider: 'BREVO_API', latencyMs: 0, error: quotaErr };
  }

  const startedAt = Date.now();
  try {
    const result = await sendViaBrevo({ to, subject, html }, brevoSlot);
    const latencyMs = Date.now() - startedAt;
    await Promise.all([
      writeEmailLog({
        recipient: recipientStr,
        subject,
        role,
        status: 'success',
        accountIndex,
        provider: 'BREVO_API',
        accountLabel,
        latencyMs,
        triggeredBy,
      }),
      recordProviderSuccess({ accountId, provider: 'BREVO_API', latencyMs }),
    ]);
    return { ok: true, accountId, provider: 'BREVO_API', messageId: result.messageId, latencyMs };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    logger.error(`Brevo API failed for account ${brevoSlot}: ${error.message}`);
    await Promise.all([
      releaseQuotaSlot(accountIndex),
      writeEmailLog({
        recipient: recipientStr,
        subject,
        role,
        status: 'failure',
        accountIndex,
        provider: 'BREVO_API',
        accountLabel,
        latencyMs,
        triggeredBy,
        error: {
          message: error.message,
          code: error.code || 'BREVO_ERROR',
        },
      }),
      recordProviderFailure({
        accountId,
        provider: 'BREVO_API',
        code: error.code || 'BREVO_ERROR',
        message: error.message,
        latencyMs,
      }),
    ]);
    return { ok: false, accountId, provider: 'BREVO_API', latencyMs, error };
  }
};

const attemptSmtpDelivery = async (smtpSlot, { to, subject, html, role, triggeredBy }) => {
  const accountIndex = smtpSlot - 1;
  const accountId = `smtp_${smtpSlot}`;
  const acc = _accounts.find((a) => a.slot === smtpSlot);
  const transporter = getTransporter(smtpSlot);
  const accountLabel = formatAccountLabel(accountIndex, 'SMTP');
  const recipientStr = Array.isArray(to) ? to.join(', ') : to;
  const limit = getSmtpLimit();

  if (!acc || !transporter) {
    const err = new Error('SMTP transporter unavailable');
    err.code = 'TRANSPORTER_MISSING';
    return { ok: false, accountId, provider: 'SMTP', latencyMs: 0, error: err };
  }

  const reserved = await reserveQuotaSlot(accountIndex, limit);
  if (!reserved) {
    const quotaErr = new Error(`Daily quota limit (${limit}) reached for ${accountLabel}`);
    quotaErr.code = 'EMAIL_QUOTA_EXHAUSTED';
    return { ok: false, quotaSkipped: true, accountId, provider: 'SMTP', latencyMs: 0, error: quotaErr };
  }

  const startedAt = Date.now();
  try {
    const info = await transporter.sendMail({ from: acc.from, to, subject, html });
    const latencyMs = Date.now() - startedAt;
    await Promise.all([
      writeEmailLog({
        recipient: recipientStr,
        subject,
        role,
        status: 'success',
        accountIndex,
        provider: 'SMTP',
        accountLabel,
        latencyMs,
        triggeredBy,
      }),
      recordProviderSuccess({ accountId, provider: 'SMTP', latencyMs }),
    ]);
    return { ok: true, accountId, provider: 'SMTP', messageId: info?.messageId || null, latencyMs };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    logger.error(`Failed to send email to ${recipientStr} using SMTP Account ${smtpSlot}:`, {
      error: error.message,
      code: error.code,
    });
    await Promise.all([
      releaseQuotaSlot(accountIndex),
      writeEmailLog({
        recipient: recipientStr,
        subject,
        role,
        status: 'failure',
        accountIndex,
        provider: 'SMTP',
        accountLabel,
        latencyMs,
        triggeredBy,
        error: {
          message: error.message,
          code: error.code || 'SMTP_ERROR',
          ...(process.env.NODE_ENV === 'development' ? { stack: error.stack } : {}),
        },
      }),
      recordProviderFailure({
        accountId,
        provider: 'SMTP',
        code: error.code || 'SMTP_ERROR',
        message: error.message,
        latencyMs,
      }),
    ]);
    return { ok: false, accountId, provider: 'SMTP', latencyMs, error };
  }
};

export const deliverDirect = async ({
  to,
  subject,
  html,
  role = 'system',
  triggeredBy = 'SYSTEM',
  accountId = null,
}) => {
  const brevoAccounts = brevoConfig.accounts;
  const smtpAccounts = discoverSmtpAccounts();
  const recipientStr = Array.isArray(to) ? to.map((t) => t.email || t).join(', ') : to;

  if (accountId) {
    if (accountId.startsWith('brevo_')) {
      const slot = parseInt(accountId.replace('brevo_', ''), 10);
      if (!Number.isInteger(slot) || !brevoAccounts.some((a) => (a.slot || 1) === slot)) {
        return { ok: false, retryable: false, code: 'ACCOUNT_NOT_FOUND', error: `Account ${accountId} is not configured` };
      }
      const attempt = await attemptBrevoDelivery(slot, { to, subject, html, role, triggeredBy });
      return attempt.ok
        ? attempt
        : {
            ok: false,
            retryable: true,
            accountId: attempt.accountId,
            provider: attempt.provider,
            latencyMs: attempt.latencyMs,
            code: attempt.error?.code || 'BREVO_ERROR',
            error: attempt.error?.message || 'Brevo delivery failed',
          };
    }

    if (accountId.startsWith('smtp_')) {
      const slot = parseInt(accountId.replace('smtp_', ''), 10);
      if (!Number.isInteger(slot) || !smtpAccounts.some((a) => (a.slot || 1) === slot)) {
        return { ok: false, retryable: false, code: 'ACCOUNT_NOT_FOUND', error: `Account ${accountId} is not configured` };
      }
      const attempt = await attemptSmtpDelivery(slot, { to, subject, html, role, triggeredBy });
      return attempt.ok
        ? attempt
        : {
            ok: false,
            retryable: true,
            accountId: attempt.accountId,
            provider: attempt.provider,
            latencyMs: attempt.latencyMs,
            code: attempt.error?.code || 'SMTP_ERROR',
            error: attempt.error?.message || 'SMTP delivery failed',
          };
    }

    return { ok: false, retryable: false, code: 'INVALID_ACCOUNT_ID', error: `Unknown account identifier: ${accountId}` };
  }

  const { eligibleBrevo, eligibleSmtp, hasConfiguredAccounts } = await getEligibleAccountIndices();

  if (!hasConfiguredAccounts) {
    logger.error('Email aborted: No Brevo API or SMTP accounts configured.');
    await writeEmailLog({
      recipient: recipientStr,
      subject,
      role,
      status: 'failure',
      accountIndex: 0,
      provider: 'NONE',
      accountLabel: 'No Configured Account',
      triggeredBy,
      error: {
        message: 'No email providers configured (missing BREVO_API_KEY and SMTP_USER)',
        code: 'EMAIL_NO_ACCOUNTS',
      },
    });
    return {
      ok: false,
      retryable: false,
      code: 'EMAIL_NO_ACCOUNTS',
      error: 'No email providers configured (missing BREVO_API_KEY and SMTP_USER)',
    };
  }

  if (eligibleBrevo.length === 0 && eligibleSmtp.length === 0) {
    logger.error('Email aborted: Daily quota exhausted across all accounts.');
    await writeEmailLog({
      recipient: recipientStr,
      subject,
      role,
      status: 'failure',
      accountIndex: 0,
      provider: 'NONE',
      accountLabel: 'Quota Exhausted',
      triggeredBy,
      error: {
        message: 'Daily sending quota exhausted across all configured email accounts',
        code: 'EMAIL_QUOTA_EXHAUSTED',
      },
    });
    return {
      ok: false,
      retryable: true,
      code: 'EMAIL_QUOTA_EXHAUSTED',
      error: 'Daily sending quota exhausted across all configured accounts',
    };
  }

  const stateMap = await getProviderStatesMap();
  const candidates = [
    ...eligibleBrevo.map((slot) => ({ type: 'BREVO_API', slot, id: `brevo_${slot}` })),
    ...eligibleSmtp.map((slot) => ({ type: 'SMTP', slot, id: `smtp_${slot}` })),
  ];

  const activeCandidates = [];
  const openCandidates = [];
  for (const cand of candidates) {
    const state = stateMap[cand.id];
    const effectiveState = state?.effectiveCircuitState || 'CLOSED';
    if (effectiveState === 'OPEN') {
      openCandidates.push({ ...cand, openUntilMs: state?.openUntil ? new Date(state.openUntil).getTime() : Infinity });
    } else {
      activeCandidates.push(cand);
    }
  }

  // Total-outage safety valve: if all quota-eligible providers are OPEN, probe the soonest-to-recover 1 candidate
  let dispatchQueue = activeCandidates;
  if (dispatchQueue.length === 0 && openCandidates.length > 0) {
    openCandidates.sort((a, b) => a.openUntilMs - b.openUntilMs);
    const probeCandidate = openCandidates[0];
    logger.warn('All email providers have OPEN circuits; probing earliest cooldown candidate as HALF_OPEN', {
      action: 'email_circuit_half_open_probe',
      resource_id: probeCandidate.id,
      openCount: openCandidates.length,
    });
    dispatchQueue = [probeCandidate];
  }

  let attemptsMade = 0;
  let quotaSkipped = 0;
  let lastAttempt = null;

  for (const cand of dispatchQueue) {
    const attempt =
      cand.type === 'BREVO_API'
        ? await attemptBrevoDelivery(cand.slot, { to, subject, html, role, triggeredBy })
        : await attemptSmtpDelivery(cand.slot, { to, subject, html, role, triggeredBy });

    if (attempt.ok) return attempt;
    if (attempt.quotaSkipped) {
      quotaSkipped += 1;
    } else {
      attemptsMade += 1;
      lastAttempt = attempt;
    }
  }

  if (attemptsMade === 0 && quotaSkipped > 0) {
    await writeEmailLog({
      recipient: recipientStr,
      subject,
      role,
      status: 'failure',
      accountIndex: 0,
      provider: 'NONE',
      accountLabel: 'Quota Exhausted',
      triggeredBy,
      error: {
        message: 'Daily sending quota exhausted across all configured email accounts',
        code: 'EMAIL_QUOTA_EXHAUSTED',
      },
    });
    return {
      ok: false,
      retryable: true,
      code: 'EMAIL_QUOTA_EXHAUSTED',
      error: 'Daily sending quota exhausted across all configured accounts',
    };
  }

  return {
    ok: false,
    retryable: true,
    accountId: lastAttempt?.accountId || null,
    provider: lastAttempt?.provider || null,
    latencyMs: lastAttempt?.latencyMs || null,
    code: lastAttempt?.error?.code || 'DELIVERY_FAILED',
    error: lastAttempt?.error?.message || 'All eligible email providers failed to deliver email',
  };
};

export const sendMail = async ({
  to,
  subject,
  html,
  role = 'system',
  triggeredBy = 'SYSTEM',
  mailType = 'generic',
  dedupeKey = undefined,
  inline = true,
}) => {
  const recipientStr = Array.isArray(to) ? to.map((t) => t.email || t).join(', ') : String(to || '');
  let outboxDoc = null;

  if (isDbConnected()) {
    try {
      outboxDoc = await EmailOutbox.create({
        ...(dedupeKey ? { dedupeKey } : {}),
        to: recipientStr,
        subject,
        html,
        role,
        mailType,
        triggeredBy,
        status: inline ? 'processing' : 'pending',
        attempts: inline ? 1 : 0,
        nextRunAt: new Date(),
        lockedAt: inline ? new Date() : null,
      });
    } catch (err) {
      if (err?.code === 11000 && dedupeKey) {
        logger.info('Duplicate EmailOutbox dedupeKey suppressed', { dedupeKey, to: recipientStr });
        return true;
      }
      logger.warn('Failed to persist EmailOutbox entry, continuing with direct delivery:', {
        error: err.message,
      });
    }
  }

  if (!inline) {
    return true;
  }

  const delivery = await deliverDirect({ to, subject, html, role, triggeredBy });

  if (outboxDoc) {
    try {
      if (delivery.ok) {
        await EmailOutbox.findByIdAndUpdate(outboxDoc._id, {
          $set: {
            status: 'sent',
            sentAt: new Date(),
            lockedAt: null,
            lastAccountId: delivery.accountId || null,
            lastProvider: delivery.provider || null,
            lastLatencyMs: delivery.latencyMs ?? null,
            lastErrorCode: null,
            lastError: null,
          },
        });
      } else if (!delivery.retryable) {
        await EmailOutbox.findByIdAndUpdate(outboxDoc._id, {
          $set: {
            status: 'dead_letter',
            lockedAt: null,
            lastAccountId: delivery.accountId || null,
            lastProvider: delivery.provider || null,
            lastLatencyMs: delivery.latencyMs ?? null,
            lastErrorCode: delivery.code || 'EMAIL_UNRECOVERABLE',
            lastError: delivery.error || 'Unrecoverable delivery failure',
          },
        });
      } else {
        await EmailOutbox.findByIdAndUpdate(outboxDoc._id, {
          $set: {
            status: 'pending',
            lockedAt: null,
            nextRunAt: new Date(Date.now() + OUTBOX_RETRY_BASE_MS),
            lastAccountId: delivery.accountId || null,
            lastProvider: delivery.provider || null,
            lastLatencyMs: delivery.latencyMs ?? null,
            lastErrorCode: delivery.code || 'DELIVERY_FAILED',
            lastError: delivery.error || 'Inline delivery failed; scheduled for retry',
          },
        });
      }
    } catch (err) {
      logger.warn('Failed to update EmailOutbox status after inline delivery:', {
        outboxId: outboxDoc._id,
        error: err.message,
      });
    }
  }

  return Boolean(delivery.ok);
};

/**
 * Dispatches an admin-initiated diagnostic test email via auto-failover or a targeted accountId.
 */
export const sendTestEmail = async ({ to, accountId = null, triggeredBy = 'ADMIN_DIAG' }) => {
  const timestamp = new Date().toISOString();

  const subject = `[NoDues Diagnostic] Email Delivery Verification (${new Date().toLocaleTimeString('en-US', { hour12: false })})`;
  const html = `
    <div style="font-family: 'Inter', system-ui, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; color: #1e293b;">
      <div style="background: #1e1b4b; padding: 20px 24px; color: #ffffff;">
        <h2 style="margin: 0; font-size: 18px; font-weight: 700;">NoDues Email System Verification</h2>
        <p style="margin: 6px 0 0 0; font-size: 12px; opacity: 0.8;">Diagnostic Test Dispatch</p>
      </div>
      <div style="padding: 24px; background: #ffffff;">
        <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.6;">
          This automated test confirms that outbound email delivery from the NoDues portal is operational.
        </p>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; font-size: 12px;">
          <div><strong>Target:</strong> ${escapeHtml(accountId || 'Auto Failover')}</div>
          <div style="margin-top: 4px;"><strong>Dispatched At:</strong> ${escapeHtml(timestamp)}</div>
        </div>
      </div>
    </div>
  `;

  const result = await deliverDirect({ to, subject, html, role: 'admin', triggeredBy, accountId });
  if (result.ok) {
    return {
      delivered: true,
      accountId: result.accountId,
      provider: result.provider,
      messageId: result.messageId,
      latencyMs: result.latencyMs,
    };
  }
  return {
    delivered: false,
    ...(result.accountId ? { accountId: result.accountId } : {}),
    ...(result.provider ? { provider: result.provider } : {}),
    ...(result.latencyMs != null ? { latencyMs: result.latencyMs } : {}),
    code: result.code || 'DELIVERY_FAILED',
    error: result.error || 'Email delivery failed',
  };
};

const escapeHtml = (value) => {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

export const sendFeedbackEmail = async (feedbackData, user, options = {}) => {
  const adminEmail = process.env.ADMIN_EMAIL || 'chandrakant@nodues.com';
  const rawRating = Number(feedbackData?.rating);
  const rating = Number.isInteger(rawRating) ? Math.min(5, Math.max(1, rawRating)) : 5;
  const description = escapeHtml(feedbackData?.description || '');
  const page = escapeHtml(feedbackData?.page || '/');
  const userAgent = escapeHtml(feedbackData?.userAgent || 'Unknown');
  const userName = escapeHtml(user?.name || 'User');
  const userRole = escapeHtml(user?.role || 'user');
  const userIdentifier = escapeHtml(user?.rollNo || user?.email || 'N/A');

  const stars = '★'.repeat(rating) + '☆'.repeat(5 - rating);
  const ratingColors = ['#ef4444', '#f97316', '#eab308', '#84cc16', '#22c55e'];
  const ratingColor = ratingColors[rating - 1] || '#2563eb';

  const subject = `[Feedback ${rating}/5] New Rating Received - From ${user?.name || 'User'}`;
  const html = `
    <div style="font-family: 'Inter', system-ui, -apple-system, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; color: #1f2937;">
      <div style="background: #2563eb; padding: 24px; color: white;">
        <h2 style="margin: 0; font-size: 20px; font-weight: 600;">New Feedback Received</h2>
        <p style="margin: 8px 0 0 0; opacity: 0.9; font-size: 14px;">Submitted via No-Due Portal</p>
      </div>
      
      <div style="padding: 24px; background: white;">
        <div style="display: flex; align-items: center; margin-bottom: 24px;">
          <div style="font-size: 24px; color: ${ratingColor}; margin-right: 12px; letter-spacing: 2px;">
            ${stars}
          </div>
        </div>

        <div style="background: #f9fafb; padding: 20px; border-radius: 8px; border: 1px solid #e5e7eb; margin-bottom: 24px;">
          <p style="margin: 0; line-height: 1.6; font-size: 15px; white-space: pre-wrap;">${description}</p>
        </div>

        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr>
            <td style="padding: 8px 0; color: #6b7280; width: 120px;">Submitted By</td>
            <td style="padding: 8px 0; font-weight: 500;">${userName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Role</td>
            <td style="padding: 8px 0; font-weight: 500; text-transform: capitalize;">${userRole}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Identifier</td>
            <td style="padding: 8px 0; font-weight: 500;">${userIdentifier}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Page</td>
            <td style="padding: 8px 0; font-weight: 500;">${page}</td>
          </tr>
        </table>
      </div>

      <div style="padding: 16px 24px; background: #f9fafb; border-top: 1px solid #e5e7eb; font-size: 12px; color: #9ca3af;">
        <p style="margin: 0;">User Agent: ${userAgent}</p>
        <p style="margin: 4px 0 0 0;">Timestamp: ${new Date().toLocaleString()}</p>
      </div>
    </div>
  `;

  return sendMail({
    to: adminEmail,
    subject,
    html,
    role: 'admin',
    mailType: 'feedback',
    triggeredBy: (user?._id || user?.userId || 'anonymous').toString(),
    ...(options.inline !== undefined ? { inline: options.inline } : {}),
    ...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
  });
};

export const sendCredentialEmail = async (to, name, identifier, password, role, options = {}) => {
  if (role === 'student' && !process.env.ENABLE_STUDENT_EMAILS) return true;

  const loginUrl = process.env.FRONTEND_URL || 'https://nodues-arcclub.tech';
  const safeName = escapeHtml(name);
  const safeIdentifier = escapeHtml(identifier);
  const safePassword = escapeHtml(password);
  const subject = `Your Credentials for ${role === 'student' ? 'Student Portal' : 'Faculty Portal'} - NDS`;
  const html = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #333;">
      <h2 style="color: #2c3e50; border-bottom: 2px solid #3498db; padding-bottom: 10px;">Welcome to No-Due System (NDS)</h2>
      <p>Hello <strong>${safeName}</strong>,</p>
      <p>Your account has been created on the No-Due Clearance System. Please use the following credentials to log in:</p>
      
      <div style="background-color: #f8f9fa; padding: 15px; border-radius: 8px; margin: 20px 0;">
        <p style="margin: 5px 0;"><strong>${role === 'student' ? 'Roll Number' : 'Email'}:</strong> ${safeIdentifier}</p>
        <p style="margin: 5px 0;"><strong>Temporary Password:</strong> ${safePassword}</p>
      </div>
      
      <p>You can access the portal here: <a href="${loginUrl}" style="color: #3498db;">${loginUrl}</a></p>
      
      <p style="background-color: #fff3cd; color: #856404; padding: 10px; border-radius: 5px; border-left: 5px solid #ffeeba;">
        <strong>Note:</strong> You will be required to change your password upon your first login for security reasons.
      </p>
      
      <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
      <p style="font-size: 12px; color: #7f8c8d;">This is an automated message. Please do not reply to this email.</p>
    </div>
  `;

  return sendMail({
    to,
    subject,
    html,
    role,
    mailType: 'credential',
    ...(options.triggeredBy ? { triggeredBy: options.triggeredBy } : {}),
    ...(options.inline !== undefined ? { inline: options.inline } : {}),
    ...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
  });
};
