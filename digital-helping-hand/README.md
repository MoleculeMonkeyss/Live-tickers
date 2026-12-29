# Shaun’s Digital Helping Hand

A working website for a personal digital assistance service. Visitors ask for help and send files. You reply, do the work with your own tools, and deliver the finished files through a private link. Donations are optional.

- [Admin guide](docs/ADMIN-GUIDE.md): how to use the dashboard day to day
- [Launch checklist](docs/LAUNCH-CHECKLIST.md): what you need to supply before going live
- [Deployment](docs/DEPLOYMENT.md): how to put it online

## Try it on your own computer

You need [Node.js](https://nodejs.org) 22.9 or newer.

```bash
cd digital-helping-hand
npm install
npm run setup     # asks for your email and a dashboard password, then creates .env
npm start
```

Open <http://localhost:3000> for the website and <http://localhost:3000/admin> for the dashboard. On your own computer, emails are not sent. They are saved in `data/email-preview` so you can read them and follow the links.

## What works now, and what needs an account

| Part | State |
| --- | --- |
| Requests, uploads, private pages, dashboard, delivery, feedback, CSV, deletion | Works as soon as it is installed |
| Email | Built and tested against a stand-in mail server. **Needs your email provider’s SMTP details.** Until then, emails wait in a queue and the dashboard says so |
| PayPal | Shows a button to your own PayPal link. **Needs your link and its currency.** The site does not track PayPal payments. You record them yourself |
| EFT | **Needs your bank details.** You confirm each payment after checking your account |
| Cryptocurrency | **Needs your public receiving address.** You confirm each payment after checking your wallet |
| Virus scanning | Not included. File types and contents are checked and programs are refused, but use antivirus on your computer |

## How it is built

One Node.js program (Express) that produces the pages, with an SQLite database and a private file folder. There is no build step.

| Path | Purpose |
| --- | --- |
| `server.js` | Starts the site, the email queue and the hourly clean-up |
| `src/routes/` | Public pages, customer pages, uploads, dashboard |
| `src/` | Settings, security, storage, email, deletion rules |
| `views/`, `public/` | Page wording and layout, styles and browser scripts |
| `data/` | Database and private files. Created when it runs, never served or added to Git |

It is made to run as **one copy** on a server with a disk that is kept. It will not work on GitHub Pages or on hosts that wipe their disk.

## Checks

```bash
npm test
```

These run the real application and cover sending requests, refusing unsafe files, private links, expiring downloads, delivery, unverified payments, CSV safety, sign-in and deletion.

## Security in brief

- Private links hold 256 bits of randomness. The database does not contain them, and each one can be replaced or turned off.
- Files have random names in a private folder. Each download uses a signed link that expires (15 minutes by default).
- The dashboard uses a strongly hashed password, optional two-step sign-in, limits on repeated tries, and protection against forged forms.
- Secrets live only in `.env`.
- Files and the database are not encrypted by the app. Choose a host that encrypts its disks.
