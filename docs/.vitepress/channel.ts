// Which docs this build is. The site has two:
// - latest: https://meghjs.github.io/       built from main (the current release)
// - next:   https://meghjs.github.io/next/  built from release/x.y.z (the coming
//           release, published to npm under the `next` dist-tag)
// The deploy workflow sets DOCS_CHANNEL=next for the second build.
export const CHANNEL: 'latest' | 'next' = process.env.DOCS_CHANNEL === 'next' ? 'next' : 'latest';

export const ORIGIN = 'https://meghjs.github.io';
export const LATEST_URL = `${ORIGIN}/`;
export const NEXT_URL = `${ORIGIN}/next/`;

/** The site's base path: `/` or `/next/`. */
export const BASE = CHANNEL === 'next' ? '/next/' : '/';

/** Absolute URL of this build, without a trailing slash. */
export const SITE = CHANNEL === 'next' ? `${ORIGIN}/next` : ORIGIN;
