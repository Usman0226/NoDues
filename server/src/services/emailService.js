import nodemailer from 'nodemailer';
import logger from '../utils/logger.js';
import EmailLog from '../models/EmailLog.js';
import EmailQuota from '../models/EmailQuota.js';
import brevoConfig from '../config/brevo.js';
import cache from '../config/cache.js';

const DEFAULT_DAILY_LIMIT = 300;
const CONNECTIVITY_TIMEOUT_MS = 8000;
const SEND_TIMEOUT_MS = 10000;
const LAST_DIAG_CACHE_KEY = 'email:diag:last_snapshot';
const LAST_DIAG_TTL_SEC = 300;

let _transporters = [];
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

  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    accounts.push({
      user: process.env.SMTP_USER.trim(),
      pass: process.env.SMTP_PASS,
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT, 10) || 587,
      from: process.env.SMTP_FROM || `No-Due Portal <${process.env.SMTP_USER.trim()}>`,
    });
  }

  let i = 2;
  while (process.env[`SMTP_USER_${i}`] && process.env[`SMTP_PASS_${i}`]) {
    const user = process.env[`SMTP_USER_${i}`].trim();
    accounts.push({
      user,
      pass: process.env[`SMTP_PASS_${i}`],
      host: process.env[`SMTP_HOST_${i}`] || process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env[`SMTP_PORT_${i}`], 10) || parseInt(process.env.SMTP_PORT, 10) || 587,
      from: process.env[`SMTP_FROM_${i}`] || process.env.SMTP_FROM || `No-Due Failover ${i} <${user}>`,
    });
    i++;
  }

  const signature = JSON.stringify(accounts.map((a) => `${a.user}:${a.host}:${a.port}:${a.pass}`));
  if (signature !== _accountsSignature) {
    _transporters.forEach((t) => {
      if (t && typeof t.close === 'function') {
        try { t.close(); } catch { /* ignore close error */ }
      }
    });
    _transporters = [];
    _accountsSignature = signature;
  }

  _accounts = accounts;
  return accounts;
};

const getTransporter = (index) => {
  if (!_transporters[index]) {
    const acc = _accounts[index];
    if (!acc) return null;

    _transporters[index] = nodemailer.createTransport({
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
    });
  }
  return _transporters[index];
};

const getTodayKey = () => new Date().toISOString().split('T')[0];

const getOrCreateTodayQuota = async () => {
  const today = getTodayKey();
  return EmailQuota.findOneAndUpdate(
    { date: today },
    { $setOnInsert: { usage: {} } },
    { upsert: true, returnDocument: 'after', lean: true }
  );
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

  brevoAccounts.forEach((acc, i) => {
    const accountIndex = -(i + 1);
    const sent = readQuotaCount(quotaUsage, accountIndex);
    list.push({
      id: `brevo_${i + 1}`,
      index: accountIndex,
      accountIndex,
      priority: list.length + 1,
      provider: 'BREVO_API',
      label: `Brevo API ${i + 1}`,
      user: maskEmail(acc.sender?.email),
      senderName: acc.sender?.name || 'No-Due Portal',
      sent,
      limit: brevoLimit,
      remaining: Math.max(0, brevoLimit - sent),
      exhausted: sent >= brevoLimit,
    });
  });

  smtpAccounts.forEach((acc, i) => {
    const sent = readQuotaCount(quotaUsage, i);
    list.push({
      id: `smtp_${i + 1}`,
      index: i,
      accountIndex: i,
      priority: list.length + 1,
      provider: 'SMTP',
      label: `SMTP Account ${i + 1}`,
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

const sendViaBrevo = async (mailOptions, accountIndex = 0) => {
  const accounts = brevoConfig.accounts;
  const account = accounts[accountIndex];
  if (!account) {
    throw new Error(`No Brevo API configuration found for account index ${accountIndex}`);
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

  if (logData.status === 'success') {
    const today = getTodayKey();
    try {
      await EmailQuota.findOneAndUpdate(
        { date: today },
        {
          $inc: { [`usage.${logData.accountIndex}`]: 1 },
          $set: { lastUpdated: new Date() },
        },
        { upsert: true }
      );
    } catch (err) {
      logger.error('Failed to update email quota:', { error: err.message });
    }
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

const checkBrevoAccount = async (account, i) => {
  const startedAt = Date.now();
  const id = `brevo_${i + 1}`;
  const label = `Brevo API ${i + 1}`;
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
        accountIndex: -(i + 1),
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
      accountIndex: -(i + 1),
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
      accountIndex: -(i + 1),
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

const checkSmtpAccount = async (acc, i) => {
  const startedAt = Date.now();
  const id = `smtp_${i + 1}`;
  const label = `SMTP Account ${i + 1}`;
  const transporter = getTransporter(i);

  if (!transporter) {
    return {
      id,
      index: i,
      accountIndex: i,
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
      index: i,
      accountIndex: i,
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
      index: i,
      accountIndex: i,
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

  brevoAccounts.forEach((account, i) => {
    const id = `brevo_${i + 1}`;
    if (!accountId || accountId === id) {
      tasks.push(checkBrevoAccount(account, i));
    }
  });

  smtpAccounts.forEach((acc, i) => {
    const id = `smtp_${i + 1}`;
    if (!accountId || accountId === id) {
      tasks.push(checkSmtpAccount(acc, i));
    }
  });

  const results = await Promise.all(tasks);
  const testedAt = new Date().toISOString();

  if (!accountId) {
    cache.set(LAST_DIAG_CACHE_KEY, { testedAt, results }, LAST_DIAG_TTL_SEC);
  } else if (results.length === 1) {
    const existing = cache.get(LAST_DIAG_CACHE_KEY);
    if (existing && Array.isArray(existing.results)) {
      const updated = existing.results.map((item) =>
        item.id === accountId ? results[0] : item
      );
      cache.set(LAST_DIAG_CACHE_KEY, { testedAt, results: updated }, LAST_DIAG_TTL_SEC);
    }
  }

  return results;
};

export const getLastConnectivitySnapshot = () => cache.get(LAST_DIAG_CACHE_KEY) || null;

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
  for (let i = 0; i < brevoAccounts.length; i++) {
    const key = (-(i + 1)).toString();
    const sent = readQuotaCount(quota?.usage, key);
    if (sent < brevoLimit) eligibleBrevo.push(i);
  }

  const eligibleSmtp = [];
  for (let i = 0; i < smtpAccounts.length; i++) {
    const sent = readQuotaCount(quota?.usage, i.toString());
    if (sent < smtpLimit) eligibleSmtp.push(i);
  }

  return {
    eligibleBrevo,
    eligibleSmtp,
    hasConfiguredAccounts: brevoAccounts.length > 0 || smtpAccounts.length > 0,
  };
};

const attemptBrevoDelivery = async (brevoIdx, { to, subject, html, role, triggeredBy }) => {
  const accountIndex = -(brevoIdx + 1);
  const accountLabel = formatAccountLabel(accountIndex, 'BREVO_API');
  const recipientStr = Array.isArray(to) ? to.map((t) => t.email || t).join(', ') : to;
  const startedAt = Date.now();

  try {
    const result = await sendViaBrevo({ to, subject, html }, brevoIdx);
    const latencyMs = Date.now() - startedAt;
    await writeEmailLog({
      recipient: recipientStr,
      subject,
      role,
      status: 'success',
      accountIndex,
      provider: 'BREVO_API',
      accountLabel,
      latencyMs,
      triggeredBy,
    });
    return { ok: true, accountId: `brevo_${brevoIdx + 1}`, provider: 'BREVO_API', messageId: result.messageId, latencyMs };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    logger.error(`Brevo API failed for account ${brevoIdx + 1}: ${error.message}`);
    await writeEmailLog({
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
    });
    return { ok: false, accountId: `brevo_${brevoIdx + 1}`, provider: 'BREVO_API', latencyMs, error };
  }
};

const attemptSmtpDelivery = async (smtpIdx, { to, subject, html, role, triggeredBy }) => {
  const acc = _accounts[smtpIdx];
  const transporter = getTransporter(smtpIdx);
  const accountLabel = formatAccountLabel(smtpIdx, 'SMTP');
  const recipientStr = Array.isArray(to) ? to.join(', ') : to;
  const startedAt = Date.now();

  if (!acc || !transporter) {
    const err = new Error('SMTP transporter unavailable');
    err.code = 'TRANSPORTER_MISSING';
    return { ok: false, accountId: `smtp_${smtpIdx + 1}`, provider: 'SMTP', latencyMs: 0, error: err };
  }

  try {
    const info = await transporter.sendMail({ from: acc.from, to, subject, html });
    const latencyMs = Date.now() - startedAt;
    await writeEmailLog({
      recipient: recipientStr,
      subject,
      role,
      status: 'success',
      accountIndex: smtpIdx,
      provider: 'SMTP',
      accountLabel,
      latencyMs,
      triggeredBy,
    });
    return { ok: true, accountId: `smtp_${smtpIdx + 1}`, provider: 'SMTP', messageId: info?.messageId || null, latencyMs };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    logger.error(`Failed to send email to ${recipientStr} using SMTP Account ${smtpIdx + 1}:`, {
      error: error.message,
      code: error.code,
    });
    await writeEmailLog({
      recipient: recipientStr,
      subject,
      role,
      status: 'failure',
      accountIndex: smtpIdx,
      provider: 'SMTP',
      accountLabel,
      latencyMs,
      triggeredBy,
      error: {
        message: error.message,
        code: error.code || 'SMTP_ERROR',
        ...(process.env.NODE_ENV === 'development' ? { stack: error.stack } : {}),
      },
    });
    return { ok: false, accountId: `smtp_${smtpIdx + 1}`, provider: 'SMTP', latencyMs, error };
  }
};

export const sendMail = async ({ to, subject, html, role = 'system', triggeredBy = 'SYSTEM' }) => {
  const { eligibleBrevo, eligibleSmtp, hasConfiguredAccounts } = await getEligibleAccountIndices();
  const recipientStr = Array.isArray(to) ? to.map((t) => t.email || t).join(', ') : to;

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
    return false;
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
    return false;
  }

  for (const brevoIdx of eligibleBrevo) {
    const attempt = await attemptBrevoDelivery(brevoIdx, { to, subject, html, role, triggeredBy });
    if (attempt.ok) return true;
  }

  for (const smtpIdx of eligibleSmtp) {
    const attempt = await attemptSmtpDelivery(smtpIdx, { to, subject, html, role, triggeredBy });
    if (attempt.ok) return true;
  }

  return false;
};

/**
 * Dispatches an admin-initiated diagnostic test email via auto-failover or a targeted accountId.
 */
export const sendTestEmail = async ({ to, accountId = null, triggeredBy = 'ADMIN_DIAG' }) => {
  const brevoAccounts = brevoConfig.accounts;
  const smtpAccounts = discoverSmtpAccounts();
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

  if (accountId) {
    if (accountId.startsWith('brevo_')) {
      const idx = parseInt(accountId.replace('brevo_', ''), 10) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= brevoAccounts.length) {
        return { delivered: false, code: 'ACCOUNT_NOT_FOUND', error: `Account ${accountId} is not configured` };
      }
      const attempt = await attemptBrevoDelivery(idx, { to, subject, html, role: 'admin', triggeredBy });
      return attempt.ok
        ? { delivered: true, accountId: attempt.accountId, provider: attempt.provider, messageId: attempt.messageId, latencyMs: attempt.latencyMs }
        : { delivered: false, accountId: attempt.accountId, provider: attempt.provider, latencyMs: attempt.latencyMs, code: attempt.error?.code, error: attempt.error?.message };
    }

    if (accountId.startsWith('smtp_')) {
      const idx = parseInt(accountId.replace('smtp_', ''), 10) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= smtpAccounts.length) {
        return { delivered: false, code: 'ACCOUNT_NOT_FOUND', error: `Account ${accountId} is not configured` };
      }
      const attempt = await attemptSmtpDelivery(idx, { to, subject, html, role: 'admin', triggeredBy });
      return attempt.ok
        ? { delivered: true, accountId: attempt.accountId, provider: attempt.provider, messageId: attempt.messageId, latencyMs: attempt.latencyMs }
        : { delivered: false, accountId: attempt.accountId, provider: attempt.provider, latencyMs: attempt.latencyMs, code: attempt.error?.code, error: attempt.error?.message };
    }

    return { delivered: false, code: 'INVALID_ACCOUNT_ID', error: `Unknown account identifier: ${accountId}` };
  }

  const { eligibleBrevo, eligibleSmtp, hasConfiguredAccounts } = await getEligibleAccountIndices();
  if (!hasConfiguredAccounts) {
    return { delivered: false, code: 'EMAIL_NO_ACCOUNTS', error: 'No email providers configured on this server' };
  }
  if (eligibleBrevo.length === 0 && eligibleSmtp.length === 0) {
    return { delivered: false, code: 'EMAIL_QUOTA_EXHAUSTED', error: 'Daily sending quota exhausted across all configured accounts' };
  }

  let lastError = null;
  for (const idx of eligibleBrevo) {
    const attempt = await attemptBrevoDelivery(idx, { to, subject, html, role: 'admin', triggeredBy });
    if (attempt.ok) {
      return { delivered: true, accountId: attempt.accountId, provider: attempt.provider, messageId: attempt.messageId, latencyMs: attempt.latencyMs };
    }
    lastError = attempt.error;
  }

  for (const idx of eligibleSmtp) {
    const attempt = await attemptSmtpDelivery(idx, { to, subject, html, role: 'admin', triggeredBy });
    if (attempt.ok) {
      return { delivered: true, accountId: attempt.accountId, provider: attempt.provider, messageId: attempt.messageId, latencyMs: attempt.latencyMs };
    }
    lastError = attempt.error;
  }

  return {
    delivered: false,
    code: lastError?.code || 'DELIVERY_FAILED',
    error: lastError?.message || 'All configured email providers failed to deliver test email',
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

export const sendFeedbackEmail = async (feedbackData, user) => {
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
    triggeredBy: (user?._id || user?.userId || 'anonymous').toString(),
  });
};

export const sendCredentialEmail = async (to, name, identifier, password, role) => {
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

  return sendMail({ to, subject, html, role });
};
