# Office Car Pool

An installable app for phone and desktop that tracks whose turn it is to drive. It works offline and syncs through a private GitHub repository.

## How the rotation works

- Each weekday, tick who is in the office. That set of people is the **group** (for example A + B when C is off).
- Every group has its **own rotation**. A turn in A + B + C does not count in A + B.
- Next in rotation is whoever drove longest ago in that group; anyone who has not driven in it yet goes first, in the order they joined.
- A **swap** (someone else drives) counts as a turn for whoever actually drove.
- Days with one person or nobody are recorded without a driver and move no rotation.
- Temporary members can be marked as left. Their past groups stay in the history.

## Run and test

    npm start      # http://localhost:8331
    npm test

There is nothing to install or build. `npm start` uses Python.

## Data

- **This repository** holds only the app code, to be served by GitHub Pages.
- **A separate private repository** (for example `carpool-data`) holds `carpool.json`. Connect it in Settings > GitHub sync with a fine-grained token limited to that repository, with **Contents: Read and write**. The token is stored only in that browser.
