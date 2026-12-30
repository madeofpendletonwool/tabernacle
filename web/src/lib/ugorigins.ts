// The Ultimate Guitar origins the bookmarklet works on and the /import-batch
// page accepts messages from. Artist pages are on www, tab pages on tabs.
//
// A test build may add fake UG origins (VITE_UG_TEST_WWW / VITE_UG_TEST_TABS,
// comma-separated) for an end-to-end run against local fixture servers.
// Normal builds never set them, so the shipped app accepts only the real ones.

const extra = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const UG_WWW = ['https://www.ultimate-guitar.com', ...extra(import.meta.env.VITE_UG_TEST_WWW)];
export const UG_TABS = ['https://tabs.ultimate-guitar.com', ...extra(import.meta.env.VITE_UG_TEST_TABS)];
export const UG_ORIGINS = [...UG_TABS, ...UG_WWW];
