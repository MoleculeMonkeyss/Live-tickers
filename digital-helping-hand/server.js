import { loadConfig } from './src/config.js';
import { createApp } from './src/app.js';

let config;
try { config = loadConfig(); } catch (e) { console.error(e.configProblem ? `\n${e.message}\n` : e); process.exit(1); }

const { app, db, mail, retention } = createApp(config);
const server = app.listen(config.port, config.host, (err) => {
  if (err) { console.error(`Could not start: ${err.message}`); process.exit(1); }
  console.log(`Website running at ${config.baseUrl}`);
  if (mail.mode === 'preview') console.log(`Email is not connected. Emails are saved in ${config.dataDir}/email-preview`);
  if (mail.mode === 'waiting') console.warn('WARNING: Email is not connected (SMTP_HOST is empty). Emails are waiting and NOT being sent.');
});
// Large videos on slow connections can take a long time. Headers must still arrive promptly.
server.requestTimeout = 3 * 60 * 60 * 1000;
server.headersTimeout = 60 * 1000;

const tidy = () => { try { retention.run(); } catch (e) { console.error('Clean-up problem:', e); } };
const send = () => mail.flush().catch((e) => console.error('Email problem:', e.message));
tidy(); send();
const timers = [setInterval(tidy, 60 * 60 * 1000), setInterval(send, 30 * 1000)];

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  timers.forEach(clearInterval);
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 10000).unref();
});
