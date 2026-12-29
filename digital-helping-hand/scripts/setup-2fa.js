import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { base32Encode, checkTotp } from '../src/security.js';
import { ask, finish, getEnv, setEnv } from './env-file.js';

const secret = base32Encode(crypto.randomBytes(20));
const uri = `otpauth://totp/${encodeURIComponent(`Helping Hand:${getEnv('ADMIN_EMAIL') || 'admin'}`)}?secret=${secret}&issuer=Helping%20Hand`;
console.log(await QRCode.toString(uri, { type: 'terminal', small: true }));
console.log(`Scan this with an authenticator app, or type in this key: ${secret}\n`);
for (;;) {
  if (checkTotp(secret, await ask('Enter the 6-digit code the app shows: '))) break;
  console.log('That code didn’t match. Check that your phone’s clock is set automatically, then try again.');
}
finish();
if (process.argv.includes('--print')) console.log(`\nADMIN_TOTP_SECRET=${secret}`);
else { setEnv({ ADMIN_TOTP_SECRET: secret }); console.log('Saved to .env. Restart the website to turn it on.'); }
