import logger from '../utils/logger.js';

export const discoverBrevoAccounts = () => {
  const accounts = [];
  const defaultSenderName = process.env.BREVO_SENDER_NAME || 'No-Due Portal';
  const defaultSenderEmail =
    process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER || 'noreply@nodues.local';

  const primaryKey = process.env.BREVO_API_KEY?.trim();
  if (primaryKey) {
    accounts.push({
      apiKey: primaryKey,
      sender: {
        name: defaultSenderName,
        email: defaultSenderEmail,
      },
    });
  }

  let i = 2;
  while (process.env[`BREVO_API_KEY_${i}`]?.trim()) {
    accounts.push({
      apiKey: process.env[`BREVO_API_KEY_${i}`].trim(),
      sender: {
        name: process.env[`BREVO_SENDER_NAME_${i}`] || defaultSenderName,
        email: process.env[`BREVO_SENDER_EMAIL_${i}`] || defaultSenderEmail,
      },
    });
    i++;
  }

  return accounts;
};

const initialAccounts = discoverBrevoAccounts();
if (initialAccounts.length === 0) {
  logger.warn('No Brevo API accounts found. Brevo API delivery will be unavailable.');
} else {
  logger.info(`Brevo API Configuration loaded with ${initialAccounts.length} accounts`);
}

const brevoConfig = {
  get accounts() {
    return discoverBrevoAccounts();
  },
  apiUrl: 'https://api.brevo.com/v3/smtp/email',
  accountInfoUrl: 'https://api.brevo.com/v3/account',
};

export default brevoConfig;
