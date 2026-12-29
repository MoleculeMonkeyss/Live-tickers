import { randomToken, hashPassword } from '../src/security.js';
import { ask, askPassword, finish, getEnv, setEnv } from './env-file.js';

console.log('This creates your private .env settings file.\n');
let email = getEnv('ADMIN_EMAIL');
while (!/^\S+@\S+\.\S+$/.test(email)) email = await ask('Your email address (used to sign in to the dashboard): ');
const values = { ADMIN_EMAIL: email };
if (!getEnv('APP_SECRET')) values.APP_SECRET = randomToken(48);
if (!getEnv('ADMIN_PASSWORD_HASH')) values.ADMIN_PASSWORD_HASH = await hashPassword(await askPassword());
setEnv(values);
finish();
console.log('\nSaved to .env. Next, run: npm start\nThen open http://localhost:3000 and http://localhost:3000/admin');
