# StudyGenius AI

## Run it on your computer
1. Install Node.js 24 from nodejs.org.
2. Get an API key at platform.claude.com and add a little credit. Set a spending limit.
3. Copy `.env.example` to `.env` and paste the key after `ANTHROPIC_API_KEY=`.
4. In this folder run: `node --env-file=.env server.js`
5. Open http://localhost:3000

No `npm install` is needed. Never share or upload `.env`.

## Put it online
1. Upload the folder to a GitHub repository (`.gitignore` keeps your key out).
2. On a host such as Render or Railway, create a web service. Start command: `node server.js`
3. Add environment variables `ANTHROPIC_API_KEY`, `NODE_ENV=production`, and `DB_PATH` pointing to a persistent disk (for example `/var/data/data.db`). Without a persistent disk, accounts can be erased on restart.

## Before real students use it
Add a privacy policy, password reset, email verification and account deletion. Anyone can make extra accounts to get more free requests, so keep the spending limit on.
The login attempt limit is per connection address and may be shared by all visitors behind a host's proxy.
