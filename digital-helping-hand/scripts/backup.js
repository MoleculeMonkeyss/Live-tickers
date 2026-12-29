// Copies the database and all files to backups/<date>. Backups contain private information: keep them safe.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
const dataDir = path.resolve(process.env.DATA_DIR || './data');
const target = path.resolve(process.argv[2] || './backups', new Date().toISOString().slice(0, 19).replace(/:/g, '-'));
fs.mkdirSync(target, { recursive: true, mode: 0o700 });
const db = new Database(path.join(dataDir, 'helping-hand.db'), { fileMustExist: true });
await db.backup(path.join(target, 'helping-hand.db'));
db.close();
fs.cpSync(path.join(dataDir, 'files'), path.join(target, 'files'), { recursive: true });
console.log(`Backup saved in ${target}`);
