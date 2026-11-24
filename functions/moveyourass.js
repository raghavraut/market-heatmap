// Undocumented rate control. Not linked from the UI, the API or the README.
const ENGINE = 'https://heatmap-engine.raghavraut29.workers.dev';

export async function onRequest(context) {
  const url = new URL(context.request.url);
  return fetch(new Request(ENGINE + url.pathname + url.search, context.request));
}
