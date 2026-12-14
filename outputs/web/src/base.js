// Where the app lives on its website: '' at the root, or '/tracker' when built with BASE_PATH=/tracker/.
export const BASE_PATH = (import.meta.env?.BASE_URL ?? '/').replace(/\/$/, '')

/** An address inside the app, for what the router cannot put it on itself: fetch, plain links, full page loads. */
export const at = (path) => BASE_PATH + path
