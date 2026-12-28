# Read reports from your computer

`tools/reports.mjs` lists bug reports and ideas, and lets the owner answer them. It needs Node.js 18 or newer.

## Set it up

1. Create a key:

   ```bash
   mkdir -p ~/.twitchunblock && openssl rand -hex 32 > ~/.twitchunblock/reports-key
   ```

2. Add it to the Worker as a secret named `REPORTS_KEY` (see [Settings](server.md#settings)).
3. Run it with your site's address:

   ```bash
   export TU_WORKER_URL=https://unblock.emilioaguirre.dev
   node tools/reports.mjs
   ```

To revoke the key, change or delete the secret.

## Read

| To see | Add |
|---|---|
| Open reports | nothing |
| Finished ones too | `--all` |
| Recent ones | `--since=7d`, or a date |
| One kind | `--kind=bug`, `idea`, `suggestion` or `other` |
| One platform | `--platform=web`, `ios`, `tvos` or `android` |
| One with its conversation | `--id fb_…` |
| Its screenshots | `--photos fb_…` |
| Its detailed logs | `--journal fb_…` |
| The raw answer | `--json` |

`--limit=N` shows up to 200. Files go to `report-photos/`, which git ignores, or to `--out=<folder>`.

## Answer

| To | Run with |
|---|---|
| Answer | `--reply fb_… "text"`, or `--file <path>` for several lines |
| Answer and change the status | `--reply fb_… "text" --to done` |
| Try it without sending | add `--dry` |
| Mark as done | `--done fb_…` |
| Change the status | `--status fb_… --to progress`, or `seen`, `accepted`, `test`, `done`, `refused` |

The person sees the answer in the site or the app. An answer has up to 2,000 characters.

The tool can't delete anything, and never shows e-mails, IP addresses or tokens. After 10 wrong keys in an hour, the Worker blocks that address until the hour ends.
