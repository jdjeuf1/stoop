# Stoop

Type a NYC address and see how it fits every roommate: cost each, commute, church, gym, groceries, must-haves, the building's city record and the landlord's track record.

    npm start    # then open http://127.0.0.1:8080 (with a pretend database)
    npm test

No accounts, API keys or build step. Data stays in the browser until someone starts a group. A group's list is stored in Firebase, encrypted with a key that exists only in the group's link.

## How it works
| File | Job |
|---|---|
| `js/listing.js` | Reads a pasted link, address or listing text, and makes the "Send to Stoop" bookmark button |
| `js/lookup.js` | Fetches addresses, city records and nearby places |
| `js/transit.js` | Finds the fastest subway trip (Dijkstra's algorithm on the MTA schedule) |
| `js/score.js` | Turns facts into 0-100 scores. The rules are all here |
| `js/sync.js` | The live shared list: encrypts it, streams changes, and combines edits made at the same time |
| `js/config.js` | The address of the Firebase database |
| `firebase-rules.json` | The database's access rules, pasted into Firebase |
| `js/store.js` | Saves, builds share links, and cleans data that arrives in one |
| `js/app.js` | Draws the page |
| `scripts/build-groceries.py` | Rebuilds the grocery chain list from Overture Maps. Re-run about once a month |
| `scripts/build-data.py` | Rebuilds `data/` from the MTA and NYC Open Data. Re-run every few months |

## Two lists
"Our group" is shared. "Just me" apartments carry a `mine` flag, are scored only for the roommate using that device (`state.me`), and are left out of everything that gets sent (`records` and `toLink` in `js/store.js`) until someone presses "Share with the group".

## Scoring rules
- Missing information is left out and lowers "facts found". It never counts as good or bad.
- A building with no city file at all is "no track record", not perfect.
- The landlord score compares hazardous violations per 100 homes, across every building registered to the same company, with the borough's rate. The borough rate counts homes in buildings of 3 or more, so treat it as a close guide.

## Limits
- Subway times are weekday daytime estimates without buses, PATH, LIRR or live delays.
- StreetEasy and Craigslist don't let other sites read their pages. A pasted link gives the address only if the link spells it out. The bookmark button reads the page the person already has open.
- Real names, budgets and addresses belong in `private/` (ignored by git), never in the code.
