const assert = require("node:assert/strict");
const { readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

// Ein fehlender Export fällt sonst erst zur Laufzeit auf — so wie
// `userCompaniesPath`, ohne den eigene Rechnungen nicht mehr erkannt wurden.
test("jeder lokal importierte Name wird vom Modul auch exportiert", () => {
  const missing = [];
  for (const file of readdirSync(__dirname).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js"))) {
    const source = readFileSync(path.join(__dirname, file), "utf8");
    for (const [, names, target] of source.matchAll(/const \{([^}]+)\} = require\("(\.\/[^"]+)"\)/g)) {
      const exported = require(path.join(__dirname, target));
      for (const name of names.split(",").map((n) => n.split(":")[0].trim()).filter(Boolean)) {
        if (!(name in exported)) missing.push(`${file}: ${name} aus ${target}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("der Nachlauf liest nur Mandanten-IDs und prüft Posteingang und Gesendet", async () => {
  const reads = [];
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(path.join(__dirname, "import.js"), "utf8"), {
    module, URL, AbortSignal,
    require(id) {
      if (id === "./paths") return require(id);
      if (id !== "firebase-admin") return {};
      return {
        credential: { applicationDefault: () => ({ getAccessToken: async () => ({ access_token: "test" }) }) },
        database: () => ({
          ref: (key) => ({
            toString: () => `https://post.example.invalid/${key}`,
            get: async () => {
              reads.push(key);
              return { val: () => key === "userDirectory" ? { user: true } : null };
            },
          }),
        }),
      };
    },
    fetch: async (url, options) => {
      assert.equal(options.headers.Authorization, "Bearer test");
      const listing = {
        "https://post.example.invalid/tenants.json?shallow=true": { betrieb: true },
        "https://post.example.invalid/privateInboxes.json?shallow=true": { betrieb: true },
        "https://post.example.invalid/privateInboxes/betrieb.json?shallow=true": { anna: true },
      }[url.href];
      assert.ok(listing, url.href);
      return Response.json(listing);
    },
  });

  await module.exports.continueImports();
  const paths = require("./paths");
  assert.deepEqual(reads, ["userDirectory", ...["user", "t:betrieb", "t:betrieb.anna"].flatMap((owner) => [
    paths.userImportStatusPath(owner), paths.userSentImportStatusPath(owner),
  ])]);
});
