// Only run inside the disposable interoperability network, never against user applications.
if (process.env.SWEBNEXT_INTEROP !== "1")
  throw new Error("Set SWEBNEXT_INTEROP=1 for the disposable test environment");
for (const [name, port, key, categories] of [
  ["sonarr", 8989, "b".repeat(32), [5030, 5040]],
  ["radarr", 7878, "c".repeat(32), [2000]],
]) {
  const base = `http://127.0.0.1:${port}/api/v3`;
  const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
  const schemas = await (
    await fetch(base + "/indexer/schema", { headers })
  ).json();
  const schema = schemas.find((x) => x.implementation === "Newznab");
  delete schema.presets;
  schema.name = "SWebNext interoperability";
  schema.enableRss = true;
  schema.enableAutomaticSearch = true;
  schema.enableInteractiveSearch = true;
  const values = {
    baseUrl: "http://127.0.0.1:3001",
    apiPath: "/api",
    apiKey: "a".repeat(64),
    categories,
  };
  schema.fields = schema.fields.map((f) => ({
    name: f.name,
    value: values[f.name] ?? f.value,
  }));
  const test = await fetch(base + "/indexer/test", {
    method: "POST",
    headers,
    body: JSON.stringify(schema),
  });
  const result = await test.text();
  console.log(
    JSON.stringify({
      name,
      testStatus: test.status,
      result: result.slice(0, 2000),
    }),
  );
  if (test.ok) {
    const saved = await fetch(base + "/indexer", {
      method: "POST",
      headers,
      body: JSON.stringify(schema),
    });
    const value = await saved.json();
    console.log(JSON.stringify({ name, saved: saved.status, id: value.id }));
  }
  const status = await (
    await fetch(base + "/system/status", { headers })
  ).json();
  console.log(JSON.stringify({ name, version: status.version }));
}
