// What may be uploaded, and checks that a file really is what its name says.
export const GROUPS = {
  'Photos and images': ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'tif', 'tiff', 'bmp', 'psd'],
  Videos: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', 'mpg', 'mpeg', '3gp'],
  'Audio and voice notes': ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'opus', 'flac', 'wma', 'amr'],
  Documents: ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages'],
  'Spreadsheets and presentations': ['xls', 'xlsx', 'ods', 'csv', 'numbers', 'ppt', 'pptx', 'odp', 'key'],
};
const ADMIN_EXTRA = ['zip', 'epub', 'srt', 'vtt', 'svg'];
export const PUBLIC_EXT = new Set(Object.values(GROUPS).flat());
export const ADMIN_EXT = new Set([...PUBLIC_EXT, ...ADMIN_EXTRA]);
const TEXT = new Set(['txt', 'md', 'csv', 'srt', 'vtt', 'svg']);
const IMAGE = new Set(GROUPS['Photos and images']);
const MEDIA = new Set([...GROUPS.Videos, ...GROUPS['Audio and voice notes']]);
const ZIPPED = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key', 'zip', 'epub']);
const OLE = new Set(['doc', 'xls', 'ppt']);

export const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const extOf = (name) => (/\.([a-z0-9]{1,10})$/i.exec(name)?.[1] || '').toLowerCase();

// Make a file name safe to show, email and save on any computer.
export function cleanName(raw) {
  let n = String(raw || '').normalize('NFC').split(/[\\/]/).pop();
  n = n.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '') // control + invisible/right-to-left characters
    .replace(/[<>:"|?*]/g, '-').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = `file-${n}`;
  if (n.length > 120) { const e = extOf(n); n = [...n].slice(0, 115 - e.length).join('').trim() + (e ? `.${e}` : ''); }
  return n || 'file';
}

const at = (b, s, o = 0) => b.length >= o + s.length && b.toString('latin1', o, o + s.length) === s;

function isProgram(b) {
  if (at(b, '#!AMR')) return false;
  if (at(b, 'MZ') || at(b, '\x7fELF') || at(b, '#!')) return true;
  if (b.length < 4) return false;
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0x0061736d].includes(b.readUInt32BE(0));
}
function family(b) {
  if (at(b, '\xff\xd8\xff') || at(b, '\x89PNG') || at(b, 'GIF8') || at(b, 'II*\0') || at(b, 'MM\0*') || at(b, 'BM') || at(b, '8BPS')) return 'image';
  if (at(b, 'RIFF')) return at(b, 'WEBP', 8) ? 'image' : 'media';
  if (at(b, 'ftyp', 4)) return /^(heic|heix|hevc|mif1|msf1|avif|heim|heis)/.test(b.toString('latin1', 8, 12)) ? 'image' : 'media';
  if (['moov', 'mdat', 'wide', 'free', 'skip'].some((s) => at(b, s, 4))) return 'media';
  if (at(b, 'ID3') || at(b, 'OggS') || at(b, 'fLaC') || at(b, '#!AMR') || at(b, '\x1aE\xdf\xa3') || at(b, '\x30\x26\xb2\x75') || at(b, '\0\0\x01\xba') || at(b, '\0\0\x01\xb3')) return 'media';
  if (b.length > 1 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && b[1] !== 0xfe && b[1] !== 0xff) return 'media';
  if (b.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (at(b, 'PK\x03\x04')) return 'zip';
  if (at(b, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return 'ole';
  if (at(b, '{\\rtf')) return 'rtf';
  return null;
}

// `head` is the first few KB of the file. Returns null if fine, or a plain-English reason.
export function checkContents(ext, head) {
  if (!head.length) return 'is empty. Please choose it again, or try a different copy.';
  if (isProgram(head)) return 'looks like a computer program, which can’t be sent here for safety reasons.';
  const f = family(head);
  let ok;
  if (TEXT.has(ext)) {
    const utf16 = at(head, '\xff\xfe') || at(head, '\xfe\xff');
    ok = utf16 || (!head.includes(0) && !['pdf', 'zip', 'ole'].includes(f));
  } else if (IMAGE.has(ext)) ok = f === 'image'; // phones often mislabel photo types, so any photo type is fine
  else if (MEDIA.has(ext)) ok = f === 'media';
  else if (ext === 'pdf') ok = f === 'pdf';
  else if (ZIPPED.has(ext)) ok = f === 'zip' || f === 'ole'; // password-protected Office files are "ole"
  else if (OLE.has(ext)) ok = f === 'ole' || f === 'zip' || f === 'rtf';
  else if (ext === 'rtf') ok = f === 'rtf';
  return ok ? null : `doesn’t seem to be a working .${ext} file. Please check it opens on your device, then try again.`;
}
