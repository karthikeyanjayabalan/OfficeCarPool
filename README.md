# Office Car Pool

An installable app for phone and desktop that tracks whose turn it is to drive. It works offline and syncs through a private GitHub repository.

## How the rotation works

- Members are **fixed** or **temporary** (Settings > Members). Each weekday, tick who is in the office.
- Or pick a **combo** such as Trio01-RKJ to tick its members in one go. The numbered combos are listed in `COMBOS` in `js/core.js`.
- The **fixed members who are in** decide the rotation. Each set of them has its own: a turn in A + B + C does not count in A + B.
- **Temporary members** never restart or move a rotation. Choose one as driver on any day; the fixed member who was next stays next.
- With fewer than two fixed members in, that exact group keeps a rotation of its own.
- These rules apply from 1 September 2026 (`FIXED_FROM` in `js/core.js`). Earlier days are judged by separate rotations for every exact group.
- Next in rotation is whoever drove longest ago in it; anyone who has not driven in it yet goes first, in the order they joined.
- A **swap** (someone else drives) counts as a turn for whoever actually drove.
- **Who drives to ZSC** (Zyed Sports City) is asked when a temporary member drives. The fixed member who went longest ago is suggested; each exact combo has its own order. It moves no driving rotation.
- Days with one person or nobody are recorded without a driver and move no rotation.
- Temporary members can be marked as left. Their past groups stay in the history.

## Run and test

    npm start      # http://localhost:8331
    npm test

There is nothing to install or build. `npm start` uses Python.

## Data

- **This repository** holds only the app code, to be served by GitHub Pages.
- **A separate private repository** (for example `carpool-data`) holds `carpool.json`. Connect it in Settings > GitHub sync with a fine-grained token limited to that repository, with **Contents: Read and write**. The token is stored only in that browser.
