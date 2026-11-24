// Undocumented rate control. Not linked from the UI, the API or the README.
export async function onRequest(context) {
  const id = context.env.HEATMAP.idFromName('heatmap');
  const stub = context.env.HEATMAP.get(id);
  return stub.fetch(new Request(context.request.url, context.request));
}
