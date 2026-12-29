// Settings that can be changed from the dashboard. Defaults are merged with
// whatever has been saved, so new settings can be added safely later.
export const DEFAULTS = {
  business: {
    name: 'Shaun’s Digital Helping Hand',
    ownerName: 'Shaun',
    email: '', phone: '', whatsapp: '', hours: '', area: 'South Africa',
  },
  legal: { responsibleParty: '', address: '', toolsUsed: '', hosting: '', reviewed: false },
  uploads: { maxFileMb: 200, maxTotalMb: 500, maxFiles: 20 },
  retention: { enabled: true, filesDays: 30, recordDays: 365, inactiveDays: 180 },
  donations: {
    enabled: false,
    intro: 'My help doesn’t depend on a donation. If I’ve made your day a little easier and you’d like to support my work, thank you. It’s completely up to you.',
    currency: 'ZAR',
    paypal: { enabled: false, url: '', currency: '' },
    eft: { enabled: false, accountHolder: '', bank: '', accountNumber: '', branchCode: '', accountType: '', swift: '', showPublicly: false },
    crypto: { enabled: false },
  },
  pricing: { enabled: false },
};

const merge = (base, saved) => {
  const out = { ...base };
  for (const k of Object.keys(saved || {})) {
    const nested = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]);
    out[k] = nested ? merge(base[k], saved[k]) : saved[k];
  }
  return out;
};

export function createSettings(db) {
  const read = db.prepare('SELECT value FROM settings WHERE key = ?');
  const write = db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const get = (key) => {
    const row = read.get(key);
    return merge(DEFAULTS[key], row ? JSON.parse(row.value) : {});
  };
  return {
    get,
    set: (key, value) => write.run(key, JSON.stringify(value)),
    all: () => Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, get(k)])),
  };
}

const PAYPAL_HOSTS = /^(www\.)?(paypal\.com|paypal\.me)$/;
export function validPaypalUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && PAYPAL_HOSTS.test(u.hostname) && !u.username && !u.port;
  } catch { return false; }
}

// Which ways to donate are switched on AND fully set up.
export function activeDonationMethods(settings, db) {
  const d = settings.get('donations');
  if (!d.enabled) return { any: false, paypal: null, eft: null, crypto: [] };
  const paypal = d.paypal.enabled && validPaypalUrl(d.paypal.url) && d.paypal.currency ? d.paypal : null;
  const e = d.eft;
  const eft = e.enabled && e.accountHolder && e.bank && e.accountNumber && e.branchCode ? e : null;
  const crypto = d.crypto.enabled ? db.prepare('SELECT * FROM wallets WHERE enabled = 1 ORDER BY id').all() : [];
  return { any: Boolean(paypal || eft || crypto.length), paypal, eft, crypto };
}
