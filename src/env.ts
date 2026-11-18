import { defineEnvVars } from "@sveltejs/kit/env";

export const variables = defineEnvVars({
  SEARCH_INDEX_URL: {
    public: true,
    static: true,
    description:
      "URL of the directory holding search.sqlite3, words.tsv.gz and documents/, built by scripts/build-search-index.ts"
  },
  ARCHIVE_COLLECTION_URL: {
    public: true,
    static: true,
    description:
      "URL of the multi-WACZ collection.json that ReplayWeb.page replays archived pages from"
  }
});
