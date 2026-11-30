"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const X = require("../logic.js");

test("cleanScanInput strips vendor barcode prefixes", () => {
  assert.strictEqual(
    X.cleanScanInput("METROCARE IMAGING CENTER LIMITED — MICL0045"),
    "MICL0045",
  );
  assert.strictEqual(
    X.cleanScanInput("METROCARE IMAGING CENTER LIMITED - MICL0045"),
    "MICL0045",
  );
  assert.strictEqual(X.cleanScanInput("VENDOR: 4CE543BWTT"), "4CE543BWTT");
});

test("cleanScanInput uppercases and trims", () => {
  assert.strictEqual(X.cleanScanInput("  micl0045  "), "MICL0045");
});

test("cleanScanInput preserves mid-code hyphens", () => {
  assert.strictEqual(X.cleanScanInput("CN-09094X"), "CN-09094X");
  assert.strictEqual(X.cleanScanInput("9cp536240y"), "9CP536240Y");
});

test("matchFields matches tag/serial columns only", () => {
  const f = {
    Title: "MICL0045",
    SerialNumber: "PW0MGGLA",
    Asset: "Laptop",
  };
  assert.strictEqual(X.matchFields(f, "micl0045"), "Title");
  assert.strictEqual(X.matchFields(f, "pw0mggla"), "SerialNumber");
  // There is no Barcode column: a stray stored barcode value must NOT match
  // (label barcodes encode the tag or serial, which match via Title/Serial).
  assert.strictEqual(X.matchFields({ Barcode: "VENDOR-99" }, "vendor-99"), null);
  // Asset (Asset Type) must NOT be matchable - typing "Laptop" is not a scan.
  assert.strictEqual(X.matchFields(f, "laptop"), null);
});

test("matchFields trims stored values so trailing spaces can't miss", () => {
  // SharePoint rust: "4P09PF3 " with a trailing space must still match a scan.
  assert.strictEqual(
    X.matchFields({ SerialNumber: "PW0MGGLA " }, "pw0mggla"),
    "SerialNumber",
  );
  assert.strictEqual(
    X.matchFields({ Title: " MICL0045 " }, "micl0045"),
    "Title",
  );
  // Padding still can't make a non-match match.
  assert.strictEqual(X.matchFields({ SerialNumber: "PW0MGGLAX " }, "pw0mggla"), null);
});

test("matchFields returns null for empty fields", () => {
  assert.strictEqual(X.matchFields(null, "micl0045"), null);
  assert.strictEqual(X.matchFields({}, "micl0045"), null);
});

test("fieldV tolerates internal-name variants", () => {
  assert.strictEqual(X.fieldV({ Asset_x0020_Type: "Laptop" }, "Asset Type"), "Laptop");
  assert.strictEqual(X.fieldV({ AssetType: "Laptop" }, "Asset Type"), "Laptop");
  assert.strictEqual(X.fieldV({ "Employee_x0020_Name": "Roy" }, "Employee Name"), "Roy");
});

test("fieldV does not match the renamed 'Asset' column", () => {
  // "Asset Type" has internal name Asset (column was renamed); the app
  // handles it with an explicit fieldV(item, "Asset") fallback at the call site.
  assert.strictEqual(X.fieldV({ Asset: "Laptop" }, "Asset Type"), undefined);
  assert.strictEqual(X.fieldV({ Model: "Lenovo L13" }, "Asset Type"), undefined);
});

test("g renders strings, lookup objects, and empty values", () => {
  assert.strictEqual(X.g("MICL0045"), "MICL0045");
  assert.strictEqual(X.g({ description: "A", lookupId: 1 }), "A, 1");
  assert.strictEqual(X.g(null), "N/A");
  assert.strictEqual(X.g(undefined), "N/A");
});

test("statusColor maps statuses", () => {
  assert.strictEqual(X.statusColor("Lost"), "#c50f1f");
  assert.strictEqual(X.statusColor("Under Repair"), "#d13438");
  assert.strictEqual(X.statusColor("In Use"), "#107c10");
  assert.strictEqual(X.statusColor("Retired"), "#605e5c");
  assert.strictEqual(X.statusColor("Left With"), "#5c2d91");
  assert.strictEqual(X.statusColor("Available"), "#ff8c00");
});

test("escapeHtml escapes specials", () => {
  assert.strictEqual(
    X.escapeHtml('<b a="x">'),
    "&lt;b a=&quot;x&quot;&gt;",
  );
});

test("levenshtein distances", () => {
  assert.strictEqual(X.levenshtein("MICL0045", "MICL0045"), 0);
  assert.strictEqual(X.levenshtein("MICL0045", "MICL0046"), 1);
  assert.strictEqual(X.levenshtein("", "ABC"), 3);
  assert.strictEqual(X.levenshtein("ABC", ""), 3);
});

test("suggestMatch suggests close values and rejects far ones", () => {
  const cands = ["MICL0045", "PW0MGGLA", "4CE543BWTT"];
  assert.strictEqual(X.suggestMatch("micl0046", cands), "MICL0045");
  assert.strictEqual(X.suggestMatch("micl0045", cands), "MICL0045");
  assert.strictEqual(X.suggestMatch("ZZZZZZZZ", cands), null);
  assert.strictEqual(X.suggestMatch("", cands), null);
});

test("collectCandidates gathers lookup values only", () => {
  const f = {
    Title: "MICL0045",
    SerialNumber: "PW0MGGLA",
    Asset: "Laptop", // excluded - not a lookup column
    Model: "Lenovo L13", // excluded
  };
  const c = X.collectCandidates(f);
  assert.deepStrictEqual(c.sort(), ["MICL0045", "PW0MGGLA"]);
});

test("findDuplicateSerials flags serials on multiple rows", () => {
  const rows = [
    { id: 1, serial: "A1" },
    { id: 2, serial: "a1" },
    { id: 3, serial: "B2" },
    { id: 4, serial: "  B2 " },
    { id: 5, serial: "" },
    { id: 6, serial: null },
  ];
  assert.deepStrictEqual(X.findDuplicateSerials(rows), [
    { serial: "A1", ids: [1, 2] },
    { serial: "B2", ids: [3, 4] },
  ]);
});

test("findDuplicateSerials handles empty lists and blank serials", () => {
  assert.deepStrictEqual(X.findDuplicateSerials([]), []);
  assert.deepStrictEqual(
    X.findDuplicateSerials([{ id: 1, serial: "" }, { id: 2 }]),
    [],
  );
});

test("choice constants match the SharePoint columns", () => {
  assert.deepStrictEqual(X.STATUS_CHOICES, [
    "In Use",
    "Available",
    "Retired",
    "Left With",
    "Lost",
  ]);
  assert.ok(X.LOCATION_CHOICES.includes("Syokimau"));
  assert.ok(X.LOCATION_CHOICES.includes("TRM Dr"));
  assert.ok(X.REGION_CHOICES.includes("Nairobi"));
});

test("filterHistory expires old entries and keeps legacy strings", () => {
  const now = Date.now();
  const ttl = 24 * 60 * 60 * 1000;
  const raw = [
    { c: "OLD", t: now - 25 * 3600 * 1000 },
    { c: "FRESH", t: now - 1000 },
    "LEGACY",
    null,
    { c: "NOSET" },
  ];
  const out = X.filterHistory(raw, now, ttl);
  assert.deepStrictEqual(
    out.map((e) => e.c),
    ["FRESH", "LEGACY", "NOSET"],
  );
});

test("mergeItems updates by id (string-compared) and appends new items", () => {
  const existing = [
    { id: 1, fields: { Title: "MICL0045", Status: "In Use" } },
    { id: 2, fields: { Title: "MICL0046" } },
  ];
  const out = X.mergeItems(existing, [
    { id: "1", fields: { Status: "Lost" } }, // number-vs-string id still matches
    { id: 3, fields: { Title: "MICL0047" } },
  ]);
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(out[0].fields, { Title: "MICL0045", Status: "Lost" });
  assert.deepStrictEqual(out[1].fields, { Title: "MICL0046" });
  assert.deepStrictEqual(out[2].fields, { Title: "MICL0047" });
  // Inputs are not mutated (the cache must stay immutable-ish).
  assert.deepStrictEqual(existing[0].fields, {
    Title: "MICL0045",
    Status: "In Use",
  });
});

test("mergeItems tolerates empty inputs", () => {
  assert.deepStrictEqual(X.mergeItems([], []), []);
  assert.strictEqual(X.mergeItems(null, [{ id: 1, fields: { A: 1 } }]).length, 1);
  assert.strictEqual(X.mergeItems([{ id: 1, fields: {} }], null).length, 1);
});

test("enqueueWrite merges patches for the same item, later values win", () => {
  const q1 = X.enqueueWrite([], { id: 7, patch: { Status: "Lost" }, ts: 1 });
  const q2 = X.enqueueWrite(q1, { id: "7", patch: { Location: "Ruiru" }, ts: 2 });
  assert.strictEqual(q2.length, 1);
  assert.deepStrictEqual(q2[0].patch, { Status: "Lost", Location: "Ruiru" });
  assert.strictEqual(q2[0].ts, 2);
});

test("enqueueWrite keeps distinct items apart and caps the queue", () => {
  let q = X.enqueueWrite([], { id: 1, patch: { LastVerified: "a" }, ts: 1 });
  q = X.enqueueWrite(q, { id: 2, patch: { LastVerified: "b" }, ts: 2 });
  assert.strictEqual(q.length, 2);
  // Cap of 3: oldest entries drop off the front.
  q = X.enqueueWrite(q, { id: 3, patch: {}, ts: 3 }, 3);
  q = X.enqueueWrite(q, { id: 4, patch: {}, ts: 4 }, 3);
  assert.deepStrictEqual(q.map((e) => e.id), [2, 3, 4]);
});

test("classifyKeyBurst detects a fast scanner burst ending in Enter", () => {
  const keys = [
    { key: "M", t: 1000 },
    { key: "I", t: 1020 },
    { key: "C", t: 1040 },
    { key: "L", t: 1060 },
    { key: "0", t: 1080 },
    { key: "0", t: 1100 },
    { key: "4", t: 1120 },
    { key: "5", t: 1140 },
    { key: "Enter", t: 1160 },
  ];
  const r = X.classifyKeyBurst(keys);
  assert.strictEqual(r.isScan, true);
  assert.strictEqual(r.text, "MICL0045");
});

test("classifyKeyBurst rejects human typing, short codes, missing Enter", () => {
  // Human-paced gaps (200ms between keys).
  const human = [
    { key: "M", t: 1000 },
    { key: "I", t: 1200 },
    { key: "C", t: 1400 },
    { key: "Enter", t: 1600 },
  ];
  assert.strictEqual(X.classifyKeyBurst(human).isScan, false);
  // Scanner-fast but too short to be a code.
  const short = [
    { key: "A", t: 1000 },
    { key: "B", t: 1010 },
    { key: "Enter", t: 1020 },
  ];
  assert.strictEqual(X.classifyKeyBurst(short).isScan, false);
  // No Enter terminator.
  const noEnter = [
    { key: "M", t: 1000 },
    { key: "I", t: 1010 },
    { key: "C", t: 1020 },
  ];
  assert.strictEqual(X.classifyKeyBurst(noEnter).isScan, false);
  // Mixed non-printables (Shift) are ignored, not counted as text.
  const shifted = [
    { key: "Shift", t: 1000 },
    { key: "M", t: 1005 },
    { key: "I", t: 1015 },
    { key: "C", t: 1025 },
    { key: "L", t: 1035 },
    { key: "Enter", t: 1045 },
  ];
  assert.strictEqual(X.classifyKeyBurst(shifted).text, "MICL");
});

test("findAssetByCode matches tag, serial and #id on enriched rows", () => {
  const items = [
    { id: "1", tag: "MICL0045", serial: "PW0MGGLA" },
    { id: "2", tag: "XL-7", serial: "MXL2153DKN" },
  ];
  assert.strictEqual(X.findAssetByCode(items, "micl0045").id, "1");
  assert.strictEqual(X.findAssetByCode(items, " MICL0045 ").id, "1");
  assert.strictEqual(X.findAssetByCode(items, "mxl2153dkn").id, "2");
  assert.strictEqual(X.findAssetByCode(items, "#2").id, "2");
  assert.strictEqual(X.findAssetByCode(items, "METROCARE IMAGING — MICL0045").id, "1");
  assert.strictEqual(X.findAssetByCode(items, "nope"), null);
  assert.strictEqual(X.findAssetByCode(items, ""), null);
});

test("findAssetByCode prefers a tag over another asset's serial", () => {
  // real shape of the register: placeholder tags sit in some serial fields, so
  // "XL-94" is both XL-171's serial and XL-94's own tag. The tag must win
  // regardless of which row the scanner walks into first.
  const serialFirst = [
    { id: "1", tag: "XL-171", serial: "XL-94" },
    { id: "2", tag: "XL-94", serial: "CNK4260PDW" },
  ];
  const tagFirst = [serialFirst[1], serialFirst[0]];
  assert.strictEqual(X.findAssetByCode(serialFirst, "XL-94").id, "2");
  assert.strictEqual(X.findAssetByCode(tagFirst, "XL-94").id, "2");
  // and the serial still resolves when nothing carries it as a tag
  assert.strictEqual(X.findAssetByCode(serialFirst, "CNK4260PDW").id, "2");
  // two assets sharing one serial: first match, but never over a real tag
  const shared = [
    { id: "1", tag: "XL-134", serial: "XL-98" },
    { id: "2", tag: "XL-172", serial: "XL-98" },
    { id: "3", tag: "XL-98", serial: "9CP541RLNV" },
  ];
  assert.strictEqual(X.findAssetByCode(shared, "xl-98").id, "3");
});

test("groupPeopleEnriched groups enriched rows and skips blanks", () => {
  const items = [
    { id: "1", employee: "Ada Kim" },
    { id: "2", employee: "  ada kim " },
    { id: "3", employee: "Ben Ochieng" },
    { id: "4", employee: "" },
    { id: "5", employee: null },
  ];
  const groups = X.groupPeopleEnriched(items);
  assert.deepStrictEqual(groups.map(g => [g.name, g.count, g.ids]), [
    ["Ada Kim", 2, ["1", "2"]],
    ["Ben Ochieng", 1, ["3"]],
  ]);
});

test("diffFields reports tracked column changes with labels", () => {
  const prev = { Title: "MICL0045", Status: "In Use", Location: "Syokimau" };
  const next = { Title: "MICL0045", Status: "Lost", Location: "Syokimau" };
  const d = X.diffFields(prev, next);
  assert.strictEqual(d.length, 1);
  assert.deepStrictEqual(d[0], { key: "status", label: "Status", from: "In Use", to: "Lost" });
});

test("diffFields treats blank and missing as equal, flags blank vs value", () => {
  // Condition "" vs absent -> no change (Status identical on both sides).
  assert.deepStrictEqual(
    X.diffFields({ Condition: "", Status: "In Use" }, { Status: "In Use" }),
    [],
  );
  // Setting a previously-blank value shows up as "N/A" -> value.
  const d = X.diffFields(
    { Title: "MICL0045" },
    { Title: "MICL0045", Condition: "New" },
  );
  assert.strictEqual(d.length, 1);
  assert.strictEqual(d[0].label, "Condition");
  assert.strictEqual(d[0].from, "N/A");
  assert.strictEqual(d[0].to, "New");
});

test("parseIdQuery accepts #<digits> only", () => {
  assert.strictEqual(X.parseIdQuery("#98"), "98");
  assert.strictEqual(X.parseIdQuery(" #98 "), "98");
  assert.strictEqual(X.parseIdQuery("#1"), "1");
  // Bare numbers are NOT id lookups (could be serial fragments).
  assert.strictEqual(X.parseIdQuery("98"), null);
  assert.strictEqual(X.parseIdQuery("#9a"), null);
  assert.strictEqual(X.parseIdQuery("#-1"), null);
  assert.strictEqual(X.parseIdQuery(""), null);
  assert.strictEqual(X.parseIdQuery(null), null);
});

test("parseIdListQuery accepts multi-number batches in any separator", () => {
  assert.deepStrictEqual(X.parseIdListQuery("39,98,23"), ["39", "98", "23"]);
  assert.deepStrictEqual(X.parseIdListQuery("39 98"), ["39", "98"]);
  assert.deepStrictEqual(X.parseIdListQuery("#39, 98;23"), ["39", "98", "23"]);
  assert.deepStrictEqual(X.parseIdListQuery(" 39 ,  98 "), ["39", "98"]);
});

test("parseIdListQuery rejects single numbers and mixed text", () => {
  // A single bare number is not a batch (and not a lookup at all).
  assert.strictEqual(X.parseIdListQuery("98"), null);
  assert.strictEqual(X.parseIdListQuery("#98"), null);
  // Any non-numeric token means this is some other search.
  assert.strictEqual(X.parseIdListQuery("39,MICL0045"), null);
  // A trailing separator is harmless.
  assert.deepStrictEqual(X.parseIdListQuery("39,98,"), ["39", "98"]);
  assert.strictEqual(X.parseIdListQuery(""), null);
  assert.strictEqual(X.parseIdListQuery(null), null);
});

test("diffFields keys let callers spot verification-only versions", () => {
  const prev = { LastVerified: "2026-08-01T10:00:00Z" };
  const next = {
    LastVerified: "2026-08-15T09:00:00Z",
    LastVerifiedBy: "Roystone Were",
  };
  const d = X.diffFields(prev, next);
  assert.ok(d.length > 0);
  assert.ok(d.every((x) => x.key === "lastverified" || x.key === "lastverifiedby"));
});

test("groupEmployees groups by trimmed case-insensitive name", () => {
  const items = [
    { id: 1, fields: { EmployeeName: "Erastus Maina" } },
    { id: 2, fields: { EmployeeName: "erastus maina " } }, // same person
    { id: 3, fields: { EmployeeName: "Roystone Licha" } },
    { id: 4, fields: { EmployeeName: "" } }, // blank - skipped
    { id: 5, fields: { Model: "no employee at all" } },
  ];
  assert.deepStrictEqual(X.groupEmployees(items), [
    { name: "Erastus Maina", count: 2 },
    { name: "Roystone Licha", count: 1 },
  ]);
  assert.deepStrictEqual(X.groupEmployees([]), []);
});

test("assetsOfEmployee matches with the same normalization", () => {
  const items = [
    { id: 1, fields: { EmployeeName: "Erastus Maina", Title: "MICL0045" } },
    { id: 2, fields: { EmployeeName: " erastus MAINA ", Title: "MICL0046" } },
    { id: 3, fields: { EmployeeName: "Someone Else" } },
  ];
  const got = X.assetsOfEmployee(items, "ERASTUS maina");
  assert.deepStrictEqual(got.map((x) => x.id), [1, 2]);
  assert.deepStrictEqual(X.assetsOfEmployee(items, ""), []);
  assert.deepStrictEqual(X.assetsOfEmployee(items, "Nobody"), []);
});

test("toCsv quotes every cell and escapes embedded quotes", () => {
  const rows = [
    { tag: "XL-1", model: [34, 72, 80, 34].map(c => String.fromCharCode(c)).join("") + " Pro, G9" },
    { tag: "XL-2", model: null },
  ];
  const csv = X.toCsv(rows, [["Tag", "tag"], ["Model", "model"], ["Who", r => "u:" + r.tag]]);
  const lines = csv.split(String.fromCharCode(13, 10));
  // header, then one line per row: a comma inside a model must not add a column
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0], ['"Tag"', '"Model"', '"Who"'].join(","));
  // an embedded double quote is doubled, so the cell survives a round trip
  assert.ok(lines[1].indexOf('""') > -1);
  // null becomes an empty quoted cell, never the text "null"
  assert.ok(lines[2].indexOf('"",') > -1 || lines[2].indexOf(',""') > -1);
  assert.ok(lines[2].indexOf("null") === -1);
  // a function column is evaluated per row
  assert.ok(lines[1].indexOf('"u:XL-1"') > -1);
});

test("toCsv handles no rows and no columns", () => {
  assert.strictEqual(X.toCsv([], [["Tag", "tag"]]), '"Tag"');
  assert.strictEqual(X.toCsv(null, null), "");
});

test("csvCell neutralises spreadsheet formulas", () => {
  // A model or employee name starting with = + - @ is executed by Excel and
  // Sheets on open. Every such cell must be prefixed so it stays text.
  const tick = String.fromCharCode(39);
  for (const risky of ["=SUM(A1:A9)", "+44700", "-1", "@here"]) {
    const cell = X.csvCell(risky);
    assert.ok(cell.indexOf(tick + risky) > -1, risky + " should be prefixed");
  }
  // ordinary text is untouched
  assert.strictEqual(X.csvCell("HP Pro Tower"), [34, 72].map(c => String.fromCharCode(c)).join("") + "P Pro Tower" + String.fromCharCode(34));
});

test("isPlaceholderSerial exempts blanks and known placeholders only", () => {
  for (const p of [null, undefined, "", "   ", "0000", " 0000 ", "-", "N/A", "n/a", "N/a"]) {
    assert.strictEqual(X.isPlaceholderSerial(p), true, JSON.stringify(p) + " should be a placeholder");
  }
  for (const real of ["9CP541RLNV", "XL-98", "CN-09094X", "312023090012", "--", "none"]) {
    assert.strictEqual(X.isPlaceholderSerial(real), false, real + " should NOT be a placeholder");
  }
});

test("findSerialCollision catches serial and tag collisions, ignores placeholders", () => {
  const items = [
    { id: "17", tag: "XL-17", serial: "9CP541RLNV" },
    { id: "94", tag: "XL-94", serial: "9CP541RLNV" },
    { id: "124", tag: "XL-171", serial: "XL-94" },
  ];
  // exact serial dupe, case-insensitive
  const hit = X.findSerialCollision(items, " 9cp541rlnv ");
  assert.strictEqual(hit && hit.type, "serial");
  assert.strictEqual(hit && String(hit.item.id), "17");
  // serial matching another asset's tag (scan would open that asset instead)
  const tagHit = X.findSerialCollision(items, "xl-171");
  assert.strictEqual(tagHit && tagHit.type, "tag");
  assert.strictEqual(tagHit && String(tagHit.item.id), "124");
  // serial hit wins over tag hit
  const both = X.findSerialCollision(items, "XL-94");
  assert.strictEqual(both && both.type, "serial");
  // placeholders and blanks never collide
  for (const p of ["", "0000", "-", "N/A"]) {
    assert.strictEqual(X.findSerialCollision(items, p), null, JSON.stringify(p));
  }
  // clean serial passes
  assert.strictEqual(X.findSerialCollision(items, "SN-UNIQUE-001"), null);
  assert.strictEqual(X.findSerialCollision([], "SN-UNIQUE-001"), null);
  // ignoreId exempts one row (edit flows)
  assert.strictEqual(X.findSerialCollision(items, "9CP541RLNV", "17").item.id, "94");
  assert.strictEqual(X.findSerialCollision([{ id: "1", tag: "XL-1", serial: "ABC" }], "abc", "1"), null);
});

test("canonicalSpelling collapses case variants to the most-used casing", () => {
  assert.deepStrictEqual(
    X.canonicalSpelling(["ERASTUS maina", "Erastus Maina", "Erastus Maina", "  ", null, "amina"]),
    ["amina", "Erastus Maina"],
  );
  // a lone variant keeps its observed casing — never invent a spelling
  assert.deepStrictEqual(X.canonicalSpelling(["amina"]), ["amina"]);
  // tie breaks alphabetically so output is deterministic
  assert.deepStrictEqual(X.canonicalSpelling(["bob", "Bob"]), ["bob"]);
  assert.deepStrictEqual(X.canonicalSpelling([]), []);
  assert.deepStrictEqual(X.canonicalSpelling(null), []);
});

test("isImeiType covers phones and tablets only", () => {
  for (const t of ["Phone", "tablet", " Tablet ", "Smartphone", "iPad", "Phones"]) assert.ok(X.isImeiType(t), t);
  for (const t of ["Laptop", "Speaker/Mic", "Microphone", "Headphones", "", null]) assert.ok(!X.isImeiType(t), String(t));
});

test("imeiProblem accepts valid 15-digit IMEIs and rejects typos", () => {
  assert.strictEqual(X.imeiProblem("490154203237518"), null);
  assert.strictEqual(X.imeiProblem("49 015420 323751 8"), null);
  assert.strictEqual(X.imeiProblem(""), null);
  assert.match(X.imeiProblem("490154203237519"), /check digit/);
  assert.match(X.imeiProblem("49015420323751"), /15 digits/);
  assert.match(X.imeiProblem("49015420323751A"), /15 digits/);
});

test("findImeiCollision and findAssetByCode use the IMEI", () => {
  const items = [
    { id: "1", tag: "XL-1", serial: "S1", imei: "490154203237518" },
    { id: "2", tag: "XL-2", serial: "S2", imei: "" },
  ];
  assert.strictEqual(X.findImeiCollision(items, "49-0154-2032-3751-8").id, "1");
  assert.strictEqual(X.findImeiCollision(items, "490154203237518", "1"), null);
  assert.strictEqual(X.findImeiCollision(items, ""), null);
  assert.strictEqual(X.findAssetByCode(items, "490154203237518").id, "1");
  assert.strictEqual(X.findAssetByCode(items, "S2").id, "2");
});
