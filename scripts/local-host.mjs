// The dev server holds the OpenAI key, so it answers only requests addressed to this computer by name.
// A web page that rebinds its own domain to 127.0.0.1 still sends its own Host header and is turned away.
export function isLocalHost(host) {
  return typeof host === 'string' && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host);
}
