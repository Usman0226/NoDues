import logger from '../utils/logger.js';

export const isPlaceholderSecret = (value) => {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/^(your[_-]|replace[_-]|placeholder|changeme|dummy|<|\[)/i.test(trimmed)) return true;
  if (/example/i.test(trimmed)) return true;
  // Detect repeated mask/placeholder suffixes like "xkeysib-xxxxxxxx" or "000000"
  if (/(.)\1{5,}/.test(trimmed)) return true;
  return false;
};

export const isPlaceholderEmail = (email) => {
  if (!email || typeof email !== 'string') return false;
  return /@(?:example\.(?:com|org|net)|your[-_.]?domain\.com)$/i.test(email.trim());
};

export const extractEnvSlotNumbers = (prefixPattern) => {
  const slots = new Set();
  for (const key of Object.keys(process.env)) {
    const match = key.match(prefixPattern);
    if (!match) continue;
    const slot = match[1] ? Number.parseInt(match[1], 10) : 1;
    if (Number.isInteger(slot) && slot >= 1) {
      slots.add(slot);
    }
  }
  return Array.from(slots).sort((a, b) => a - b);
};

export const discoverBrevoAccounts = () => {
  const accounts = [];
  const seenApiKeys = new Set();
  const defaultSenderName = process.env.BREVO_SENDER_NAME || 'No-Due Portal';
  const defaultSenderEmail =
    process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER || 'noreply@nodues.local';

  const slots = extractEnvSlotNumbers(/^BREVO_API_KEY(?:_(\d+))?$/);

  for (const slot of slots) {
    const rawKey = slot === 1 ? process.env.BREVO_API_KEY : process.env[`BREVO_API_KEY_${slot}`];
    const apiKey = rawKey?.trim();
    if (!apiKey || isPlaceholderSecret(apiKey)) continue;

    const explicitEmail =
      slot === 1 ? process.env.BREVO_SENDER_EMAIL?.trim() : process.env[`BREVO_SENDER_EMAIL_${slot}`]?.trim();
    if (explicitEmail && isPlaceholderEmail(explicitEmail)) {
      continue;
    }

    if (seenApiKeys.has(apiKey)) {
      logger.warn('Duplicate Brevo API key detected and skipped', { slot });
      continue;
    }
    seenApiKeys.add(apiKey);

    const senderName =
      (slot === 1 ? process.env.BREVO_SENDER_NAME : process.env[`BREVO_SENDER_NAME_${slot}`]) ||
      defaultSenderName;
    const senderEmail = explicitEmail || defaultSenderEmail;

    accounts.push({
      slot,
      id: `brevo_${slot}`,
      accountIndex: -slot,
      apiKey,
      sender: {
        name: senderName,
        email: senderEmail,
      },
    });
  }

  return accounts;
};

const initialAccounts = discoverBrevoAccounts();
if (initialAccounts.length === 0) {
  logger.warn('No Brevo API accounts found. Brevo API delivery will be unavailable.');
} else {
  logger.info(`Brevo API Configuration loaded with ${initialAccounts.length} unique account(s)`);
}

const brevoConfig = {
  get accounts() {
    return discoverBrevoAccounts();
  },
  apiUrl: 'https://api.brevo.com/v3/smtp/email',
  accountInfoUrl: 'https://api.brevo.com/v3/account',
};

export default brevoConfig;

