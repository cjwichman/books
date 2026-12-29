# Books

Private reading log. Installable web app for iPhone and Android, hosted on GitHub Pages.

Live: https://www.caseyjwichman.com/books/
Demo with sample books and no account: https://www.caseyjwichman.com/books/?demo

## What it does

- Search by title, author, or both (Open Library and Google Books, asked together). Joined and split words match, so "understory" finds "Under Story". The last word can be unfinished. Google Books finds most misspelled titles and names. Add by hand when a search misses.
- Four shelves: Reading, To read, Read, DNF.
- Start date, finish date, rating in half stars. A finish date up to today moves a book to Read, and a start date moves it from To read to Reading. Dates in the future, or a finish before the start, are turned down.
- Library sorted by author or title. Read is sorted by finish date, newest first, unless changed.
- Year view: books finished per month, then the list by month. DNF books are not counted.
- Export to CSV from the menu.
- Light and dark, following the system unless changed with the button at the top.
- Feedback form in the menu, emailed through Formspree. Hidden until `feedbackUrl` is set in `config.js`.

## Where the data lives

- Supabase project `sdbstvttikbudpldlxdx`, table `public.books`. One row per book per user.
- Row-level security restricts every query to the signed-in user's rows. The project owner can still read all rows in the dashboard.
- Each phone keeps a full copy in local storage. Changes made offline are queued and sent on reconnect. A gold dot in the header marks unsent changes.
- Covers of library books are saved on each device, so they show at once and offline.
- The library opens from the copy on the device, also without a connection or after the sign-in has expired. Signing out removes the copy.
- Removing a book sets `deleted = true` so the removal reaches other devices.

## Setup, once

1. Supabase SQL editor: run `schema.sql`.
2. Google Cloud Console: create an OAuth client, type Web application. Authorized redirect URIs: `https://www.caseyjwichman.com/books/` and `https://sdbstvttikbudpldlxdx.supabase.co/auth/v1/callback`. The client ID goes in `config.js`. The secret goes only in Supabase.
3. Supabase, Authentication, Providers, Google: enable and paste the client ID and secret.
4. Supabase, Authentication, URL Configuration: site URL `https://www.caseyjwichman.com/books/`. Redirect URLs: the same address, `https://caseyjwichman.com/books/`, and `https://cjwichman.github.io/books/`.
5. GitHub, Settings, Pages: deploy from branch `main`, folder `/`.

## Moving to another address

1. Google Cloud Console: add the new address as an authorized redirect URI.
   Also add the address to the website restrictions of the Google Books API key.
2. `config.js`: set `googleRedirect` to the new address, with the trailing slash.
3. Supabase, Authentication, URL Configuration: update the site URL and redirect URLs.
4. Install the app again on each phone. Changes made offline must sync first, because local storage does not move.

## Install on a phone

- iPhone: open the live link in Safari, Share, Add to Home Screen.
- Android: open the live link in Chrome, menu, Add to Home screen.

## Files

- `index.html`, `app.css`, `app.js`: the app. No build step.
- `config.js`: Supabase URL and publishable key. Google Books key, restricted to this site in Google Cloud, and the daily limit on Google Books requests per device.
- `schema.sql`: table, policies, grants.
- `sw.js`, `manifest.webmanifest`, `icons/`: home-screen install and offline shell.
- `fonts/`: Instrument Sans (SIL Open Font License). `vendor/supabase.js`: supabase-js 2.121.0.

## Free-plan note

Supabase pauses a free project after a week of low activity. A warning email arrives first. Restoring a paused project is one click in the dashboard.
