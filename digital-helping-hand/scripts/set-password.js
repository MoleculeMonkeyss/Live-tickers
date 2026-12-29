import { hashPassword } from '../src/security.js';
import { askPassword, finish, setEnv } from './env-file.js';

const hash = await hashPassword(await askPassword());
finish();
if (process.argv.includes('--print')) console.log(`\nADMIN_PASSWORD_HASH=${hash}`);
else { setEnv({ ADMIN_PASSWORD_HASH: hash }); console.log('Saved to .env. Restart the website to use the new password.'); }
