import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
const { retention, db } = createApp(loadConfig());
const n = retention.run();
console.log(`Deleted ${n.files} expired file(s), ${n.requests} request(s) and ${n.drafts} unfinished upload(s).`);
db.close();
