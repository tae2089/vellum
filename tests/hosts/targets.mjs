export const targets = [
  "angular21",
  "angular22",
  "svelte",
  "wc",
  "react18",
  "react19",
  "vue34",
  "vue3",
];
export function address(name) {
  const key = `VELLUM_HOST_${name.toUpperCase()}`;
  const host = process.env[`${key}_ADDRESS`] ?? "localhost";
  const port = Number(process.env[`${key}_PORT`] ?? 5280 + targets.indexOf(name));
  return { host, port, url: `http://${host}:${port}` };
}
