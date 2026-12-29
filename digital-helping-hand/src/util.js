export class UserError extends Error {
  constructor(message, status = 400, title) { super(message); this.status = status; this.title = title; this.friendly = true; }
}

export const TYPES = {
  photo: { label: 'Photo or image', hint: 'Fix, brighten, crop, repair or change a picture' },
  video: { label: 'Video or audio', hint: 'Trim, join, convert or clean up a recording' },
  document: { label: 'Document or spreadsheet', hint: 'Format, correct, convert or lay out a file' },
  writing: { label: 'Writing or general question', hint: 'Help finding the words, or understanding something' },
  other: { label: 'Something else', hint: 'Not sure where it fits? Choose this one' },
};

export const STATUSES = {
  received: { label: 'Received', text: 'Your request has arrived safely. I’ll read it soon.' },
  under_review: { label: 'Under Review', text: 'I’m reading through your request and working out the best way to help.' },
  waiting: { label: 'Waiting for Your Reply', text: 'I have a question for you. Please read my message below and send me a reply.' },
  in_progress: { label: 'In Progress', text: 'I’m working on your request now.' },
  completed: { label: 'Completed', text: 'Your work is ready.' },
  closed: { label: 'Closed', text: 'This request is finished and has been closed.' },
};
export const FINISHED = ['completed', 'closed'];
export const RATINGS = { 5: 'Very happy', 4: 'Happy', 3: 'It was okay', 2: 'Unhappy', 1: 'Very unhappy' };
export const METHODS = { paypal: 'PayPal', eft: 'EFT / bank transfer', crypto: 'Cryptocurrency', other: 'Other' };
export const PAYMENT_STATUS = { unverified: 'Not yet confirmed', confirmed: 'Received', not_received: 'Not received' };

export function formatters(timeZone) {
  const make = (o) => new Intl.DateTimeFormat('en-GB', { timeZone, ...o });
  const day = make({ day: 'numeric', month: 'long', year: 'numeric' });
  const both = make({ day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return {
    date: (v) => (v ? day.format(new Date(v)) : ''),
    dateTime: (v) => (v ? both.format(new Date(v)) : ''),
    // A plain calendar date (YYYY-MM-DD) with no time zone shifting.
    plainDate: (v) => (v ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${v}T00:00:00Z`)) : ''),
    localDay: (v = Date.now()) => iso.format(new Date(v)),
    size: (n) => (n < 1024 ? `${n} bytes` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1).replace('.0', '')} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`),
    money: (cents, currency) => {
      const [whole, dec] = (cents / 100).toFixed(2).split('.');
      const n = whole.replace(/\B(?=(\d{3})+$)/g, '\u00a0') + '.' + dec;
      return currency === 'ZAR' ? `R${n}` : `${currency} ${n}`;
    },
  };
}

// Start (or end) of a calendar day in the site's time zone, as an ISO instant.
export function dayBoundary(day, timeZone, end = false) {
  if (!isDate(day)) return null;
  const guess = new Date(`${day}T00:00:00Z`).getTime() + (end ? 864e5 : 0);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(guess).map((x) => [x.type, Number(x.value)]));
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
  return new Date(guess - offset).toISOString();
}

export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
export const isEmail = (s) => s.length <= 254 && /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\.]{2,}$/.test(s);
export const oneLine = (s, max = 200) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max);
export const multiLine = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim();

// Reads amounts the way people type them here: 250, R250, 1 250.50, 1 250,50
export function parseMoney(raw) {
  let s = String(raw ?? '').replace(/[\s\u00a0]/g, '').replace(/^(R|ZAR|\$|€|£|[A-Z]{3})/i, '');
  if (!s) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  s = s.replace(',', '.');
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return NaN;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 ? cents : NaN;
}

// Stop spreadsheet programs from treating customer text as a formula.
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
