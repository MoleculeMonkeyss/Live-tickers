import path from 'node:path';

// All secrets and server-level settings come from environment variables.
// Things Shaun changes day to day (prices, wording, limits) live in the
// database instead - see settings.js.
export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const dataDir = path.resolve(env.DATA_DIR || './data');
  const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '').trim() !== '' ? Number(v) : d);

  const config = {
    production,
    port: num(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    baseUrl: (env.BASE_URL || `http://localhost:${num(env.PORT, 3000)}`).replace(/\/+$/, ''),
    appSecret: env.APP_SECRET || '',
    adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPasswordHash: env.ADMIN_PASSWORD_HASH || '',
    adminTotpSecret: (env.ADMIN_TOTP_SECRET || '').replace(/\s/g, ''),
    // Number of reverse proxies in front of the app (so rate limits see real visitors).
    trustProxy: num(env.TRUST_PROXY, 0),
    dataDir,
    timeZone: env.TIME_ZONE || 'Africa/Johannesburg',
    maxStorageBytes: num(env.MAX_STORAGE_GB, 20) * 1024 ** 3,
    // Upper limit that the admin settings page can never exceed.
    hardMaxFileMb: num(env.HARD_MAX_FILE_MB, 1024),
    downloadLinkMinutes: num(env.DOWNLOAD_LINK_MINUTES, 15),
    smtp: env.SMTP_HOST
      ? {
          host: env.SMTP_HOST,
          port: num(env.SMTP_PORT, 587),
          secure: env.SMTP_SECURE === 'true' || num(env.SMTP_PORT, 587) === 465,
          user: env.SMTP_USER || '',
          pass: env.SMTP_PASS || '',
        }
      : null,
    mailFrom: env.MAIL_FROM || '',
    notifyEmail: (env.NOTIFY_EMAIL || env.ADMIN_EMAIL || '').trim(),
  };

  const problems = [];
  if (config.appSecret.length < 32) problems.push('APP_SECRET must be set to a random value of at least 32 characters (run "npm run setup").');
  if (!config.adminEmail) problems.push('ADMIN_EMAIL must be set.');
  if (!/^scrypt:/.test(config.adminPasswordHash)) problems.push('ADMIN_PASSWORD_HASH must be set (run "npm run set-password").');
  if (config.smtp && !config.mailFrom) problems.push('MAIL_FROM must be set when SMTP_HOST is set.');
  if (production && !config.baseUrl.startsWith('https://')) problems.push('BASE_URL must start with https:// in production.');
  if (problems.length) {
    const err = new Error('The site cannot start yet:\n - ' + problems.join('\n - '));
    err.configProblem = true;
    throw err;
  }
  return config;
}
