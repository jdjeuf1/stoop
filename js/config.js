// Where the shared list lives. This address isn't a secret: the data there is encrypted, and the key
// is only in each group's private link. On your own computer, "npm start" provides a pretend database.
const LIVE = 'https://stoop-ce5a3-default-rtdb.firebaseio.com';
export const DATABASE = globalThis.location?.hostname === '127.0.0.1' ? location.origin : LIVE;
