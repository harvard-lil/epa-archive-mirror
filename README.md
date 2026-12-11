# EPA Archive Mirror

A static search and discovery layer for the [EPA Archive Mirror](https://source.coop/harvard-lil/epa-archive/), containing a snapshot of the U.S. Environmental Protection Agency's Web Archive. The application supports full-text search over the archive's web pages and PDFs, and displays archived pages in an embedded [ReplayWeb.page](https://replayweb.page/) viewer.

Built with [SvelteKit](https://svelte.dev/docs/kit/), [Tailwind](https://tailwindcss.com/), and [sql.js-httpvfs](https://github.com/phiresky/sql.js-httpvfs/). Developed and maintained by the Harvard [Library Innovation Lab](https://lil.law.harvard.edu/) as part of our [Public Data Project](https://lil.law.harvard.edu/our-work/public-data-project/).

## Contents

- [Development](#development)
- [Building the search index](#building-the-search-index)
- [Deploying](#deploying)
- [Third-party software](#third-party-software)

## Development

Node.js 22.18 or later is required for development. To configure a development environment, follow these steps:

1. From the project root, execute `npm install`.

2. Create a `.env` file like so:

   ```sh
   SEARCH_INDEX_URL=https://data.source.coop/harvard-lil/epa-archive/_search/
   ARCHIVE_COLLECTION_URL=https://data.source.coop/harvard-lil/epa-archive/collection.json
   ```

   To develop against a local collection instead, point these variables at a static file server that supports range requests and cross-origin requests.

3. Use the following commands as needed:

   ```sh
   npm run dev     # Run dev server
   npm run check   # Type-check
   npm run lint    # Prettier and ESLint
   npm run format  # Fix formatting
   ```

In development mode, the site is served from the root. Production builds, including `npm run preview`, are served from `/epa-archive-mirror/`, so every internal link must go through `resolve()` from `$app/paths`.

## Building the search index

The index is built offline from a local copy of the EPA Archive Mirror web archive collection. (This can be found in our [repository on Source Cooperative](https://source.coop/harvard-lil/epa-archive/).)

1. Extract text for full-text search:

   ```sh
   npm run extract-text -- --collection path/to/collection.json --output documents.jsonl.gz --skipped-log skipped.jsonl
   ```

2. Build the index:

   ```sh
   npm run build:search-index -- --documents documents.jsonl.gz --output search-index
   ```

3. Upload the contents of `search-index/`, along with `documents.jsonl.gz`, to the search index directory in your production environment. On Source Cooperative, this is [`_search/`](https://source.coop/harvard-lil/epa-archive/_search/).:

## Deploying

To build and deploy the application to GitHub Pages, run the following:

```sh
npm run deploy
```

Note that production builds (`npm run build` and `npm run deploy`) read their settings from `.env.production` rather than `.env`. If that file is missing, the build uses `.env` as a fallback.

## Third-party software

Archived pages are replayed with [ReplayWeb.page](https://github.com/webrecorder/replayweb.page) by Webrecorder, used unmodified under the [GNU Affero General Public License 3.0](https://www.gnu.org/licenses/agpl-3.0.html). Its version is pinned exactly in `package.json`, and its files are served from `node_modules/replaywebpage` by [`src/routes/replay/[file]/+server.ts`](src/routes/replay/[file]/+server.ts).
