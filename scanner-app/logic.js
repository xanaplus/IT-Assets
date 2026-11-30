// Xana Asset Lookup - pure logic (no DOM, no storage). Loaded by the app as a
// global `Xana` and by tests via require().
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Xana = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Flatten a field value for display: strings pass through unchanged,
  // SharePoint lookup objects get their values joined.
  function g(v) {
    if (v === undefined || v === null) return "N/A";
    if (typeof v === "string") return v;
    if (typeof v === "object") {
      const s = Object.values(v).join(", ");
      return s !== "" ? s : "N/A";
    }
    const s = String(v);
    return s !== "" ? s : "N/A";
  }

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  }

  function statusColor(status) {
    const s = (status || "").toLowerCase();
    if (s.includes("repair") || s.includes("broken")) return "#d13438";
    if (s.includes("lost")) return "#c50f1f";
    if (s.includes("available")) return "#ff8c00";
    if (s.includes("retired")) return "#605e5c";
    if (s.includes("left")) return "#5c2d91";
    return "#107c10";
  }

  // Normalize a SharePoint field name: decode _xNNNN_ hex escapes (e.g.
  // "Asset_x0020_Type" -> "Asset Type"), lowercase, drop non-alphanumerics.
  function normKey(s) {
    return s
      .toLowerCase()
      .replace(/_x([0-9a-f]{4})_/gi, (m, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      )
      .replace(/[^a-z0-9]/g, "");
  }

  // Look up a Graph field by display name, tolerating internal-name
  // variations ("Asset Type" may come back as "AssetType" or
  // "Asset_x0020_Type").
  function fieldV(fields, name) {
    const want = normKey(name);
    for (const k of Object.keys(fields || {})) {
      if (normKey(k) === want) return fields[k];
    }
    return undefined;
  }

  // Normalize whatever was scanned or typed: uppercase, trim, and strip
  // vendor barcode prefixes like "METROCARE IMAGING CENTER LIMITED — MICL0045"
  // (a spaced hyphen is treated as a separator too, but mid-code hyphens
  // like CN-09094X are left alone).
  function cleanScanInput(s) {
    let v = String(s || "").trim().toUpperCase();
    const parts = v.split(/[—–]/);
    if (parts.length > 1) v = parts[parts.length - 1].trim();
    else {
      const c = v.split(/:/);
      if (c.length > 1) v = c[c.length - 1].trim();
      else {
        const h = v.split(/\s+-\s+/);
        if (h.length > 1) v = h[h.length - 1].trim();
      }
    }
    return v;
  }

  // Returns the matched field key if `fields` matches the cleaned value
  // against any lookup column, otherwise null. Both sides are trimmed:
  // SharePoint values sometimes carry trailing spaces (e.g. "4P09PF3 "), and
  // an untrimmed stored value would silently miss a scan. There is
  // deliberately NO Barcode column: the barcode on an asset label encodes
  // the tag itself (or the serial), so tag/serial matching covers scans.
  function matchFields(f, clean) {
    for (const key of Object.keys(f || {})) {
      const k = key.toLowerCase().replace(/[^a-z]/g, "");
      const isKey =
        k === "assettag" ||
        k === "title" ||
        k === "serialnumber" ||
        k === "serial";
      if (isKey && String(f[key]).toLowerCase().trim() === clean) return key;
    }
    return null;
  }

  // Candidate values (titles/tags/serials) from a fields object, for
  // fuzzy "did you mean" suggestions.
  function collectCandidates(fields) {
    const out = [];
    for (const key of Object.keys(fields || {})) {
      const k = key.toLowerCase().replace(/[^a-z]/g, "");
      const isKey =
        k === "assettag" ||
        k === "title" ||
        k === "serialnumber" ||
        k === "serial";
      if (isKey) {
        const v = String(fields[key] || "").trim();
        if (v) out.push(v);
      }
    }
    return out;
  }

  // Edit distance (Levenshtein).
  function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = [];
    for (let i = 0; i <= m; i++) {
      dp[i] = [i];
      for (let j = 1; j <= n; j++) dp[i][j] = 0;
    }
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      }
    }
    return dp[m][n];
  }

  // Best fuzzy suggestion within threshold (distance <= 2), or null.
  function suggestMatch(input, candidates) {
    const u = String(input || "").toUpperCase().trim();
    if (!u) return null;
    let best = null;
    let bestD = Infinity;
    for (const c of candidates) {
      const cv = String(c || "").toUpperCase().trim();
      if (!cv) continue;
      const d = levenshtein(u, cv);
      if (d < bestD) {
        bestD = d;
        best = cv;
      }
    }
    if (best && bestD <= 2) return best;
    return null;
  }

  // SharePoint Choice-column values (ground truth from the list schema). The
  // app's edit dropdowns must only offer these - Choice columns reject values
  // that aren't in the list.
  const STATUS_CHOICES = ["In Use", "Available", "Retired", "Left With", "Lost"];
  const LOCATION_CHOICES = [
    "Syokimau",
    "Katani",
    "Ruiru",
    "Githurai",
    "Lumumba Dr",
    "TRM Dr",
  ];
  const REGION_CHOICES = ["Nairobi", "Kiambu"];
  const ASSET_TYPE_CHOICES = [
    "Laptop",
    "CPU",
    "Monitor",
    "Printer",
    "Scanner",
    "Mouse",
    "Keyboard",
    "Phone",
    "POS",
    "Cash Drawer",
    "Scale",
    "Speaker/Mic",
    "Router",
    "Switch",
    "UNVR",
    "Camera",
    "TV",
  ];

  // Find serial numbers that appear on more than one asset row. `rows` are
  // normalized records ({ id, serial, ... }); returns [{ serial, ids }] sorted.
  function findDuplicateSerials(rows) {
    const seen = new Map();
    for (const r of rows || []) {
      const s = String((r && r.serial) || "").trim().toUpperCase();
      if (!s) continue;
      if (!seen.has(s)) seen.set(s, []);
      seen.get(s).push(r.id);
    }
    const dups = [];
    for (const [serial, ids] of seen) {
      if (ids.length > 1) dups.push({ serial: serial, ids: ids.slice() });
    }
    return dups.sort((a, b) => a.serial.localeCompare(b.serial));
  }

  // Placeholder serials carry no identity ("to be added later") and are
  // deliberately exempt from duplicate enforcement, in the add form and in
  // migration 0030's partial unique index. Both lists must stay in sync:
  // lowercase, trimmed. Live counts 2026-09-14: 0000 x21, "-" x6, "n/a" x4.
  const PLACEHOLDER_SERIALS = ["0000", "-", "n/a"];
  function isPlaceholderSerial(s) {
    const v = String(s == null ? "" : s).trim().toLowerCase();
    if (!v) return true;
    return PLACEHOLDER_SERIALS.indexOf(v) > -1;
  }

  // IMEI applies to phones and tablets only. Exact type names (not a
  // substring test) so "Speaker/Mic"-style types never match "phone".
  function isImeiType(type) {
    return /^(phone|tablet|mobile phone|smartphone|ipad)s?$/i.test(String(type == null ? "" : type).trim());
  }
  // Keep digits only: IMEIs are often copied as "35 209900 176148 1".
  function normalizeImei(s) {
    return String(s == null ? "" : s).replace(/[\s\-\/.]/g, "");
  }
  // null when valid (or blank), else a message. An IMEI is 15 digits whose
  // last digit is a Luhn check digit, so typos are caught before saving.
  function imeiProblem(s) {
    const v = normalizeImei(s);
    if (!v) return null;
    if (!/^\d{15}$/.test(v)) return "IMEI must be 15 digits (dial *#06# on the device to see it).";
    let sum = 0;
    for (let i = 0; i < 15; i++) {
      let d = v.charCodeAt(i) - 48;
      if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    return sum % 10 === 0 ? null : "IMEI " + v + " fails its check digit — re-check the number.";
  }
  // Another asset already carrying this IMEI, or null.
  function findImeiCollision(items, imei, ignoreId) {
    const v = normalizeImei(imei);
    if (!v) return null;
    for (const it of items || []) {
      if (ignoreId != null && String(it && it.id) === String(ignoreId)) continue;
      if (it && normalizeImei(it.imei) === v) return it;
    }
    return null;
  }

  // Would `serial` collide if added to `items` (enriched rows
  // { id, tag, serial })? Returns null when clean, otherwise
  // { type: "serial", item } (another asset already carries it) or
  // { type: "tag", item } (it matches another asset's tag, so a serial scan
  // would open that asset instead — tags win per findAssetByCode).
  // Placeholders never collide. Case-insensitive, trimmed. `ignoreId`
  // exempts one row (edit flows reuse this helper later).
  function findSerialCollision(items, serial, ignoreId) {
    const clean = String(serial == null ? "" : serial).trim().toLowerCase();
    if (!clean || isPlaceholderSerial(clean)) return null;
    const ignore = ignoreId == null ? null : String(ignoreId);
    for (const it of items || []) {
      if (ignore !== null && String(it && it.id) === ignore) continue;
      if (String((it && it.serial) || "").trim().toLowerCase() === clean) {
        return { type: "serial", item: it };
      }
    }
    for (const it of items || []) {
      if (ignore !== null && String(it && it.id) === ignore) continue;
      if (String((it && it.tag) || "").trim().toLowerCase() === clean) {
        return { type: "tag", item: it };
      }
    }
    return null;
  }

  // Collapse spelling variants ("ERASTUS maina" vs "Erastus Maina") to the
  // most frequently used casing per case-insensitive group, sorted for
  // display. Powers the employee suggestion list in assets/index.html, so
  // the dropdown nudges toward one spelling per person instead of echoing
  // every variant ever typed. Ties break alphabetically for determinism.
  function canonicalSpelling(values) {
    const groups = new Map();
    for (const v0 of values || []) {
      const raw = String(v0 == null ? "" : v0).trim();
      if (!raw) continue;
      const k = raw.toLowerCase();
      if (!groups.has(k)) groups.set(k, new Map());
      const m = groups.get(k);
      m.set(raw, (m.get(raw) || 0) + 1);
    }
    return [...groups.values()]
      .map((m) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0])
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }

  // Filter history entries to those newer than ttl ms. Legacy string entries
  // (no timestamp) are treated as fresh from `now`.
  function filterHistory(raw, now, ttl) {
    const fresh = [];
    for (const x of raw) {
      if (typeof x === "string") {
        fresh.push({ c: x, t: now });
      } else if (x && typeof x === "object" && x.c) {
        const t = x.t || now;
        if (now - t < ttl) fresh.push({ c: x.c, t: t });
      }
    }
    return fresh;
  }

  // Merge incoming [{id, fields}] into an existing cached item list by id
  // (string-compared): incoming field values win, new items are appended.
  // Used by the offline data cache - a partial refresh (one matched item, a
  // field patch) updates the cache without a full refetch.
  function mergeItems(existing, incoming) {
    const out = [];
    const index = new Map();
    for (const it of existing || []) {
      const k = String(it.id);
      if (index.has(k)) continue;
      index.set(k, out.length);
      out.push({ id: it.id, fields: Object.assign({}, it.fields) });
    }
    for (const it of incoming || []) {
      const k = String(it.id);
      if (index.has(k)) {
        const i = index.get(k);
        out[i].fields = Object.assign({}, out[i].fields, it.fields);
      } else {
        index.set(k, out.length);
        out.push({ id: it.id, fields: Object.assign({}, it.fields) });
      }
    }
    return out;
  }

  // Add a write to the offline sync queue, merging patches that target the
  // same item (later field values win) and capping the queue length (oldest
  // whole entries drop off the front).
  function enqueueWrite(queue, entry, max) {
    const cap = max || 50;
    const q = [];
    let merged = false;
    for (const e of queue || []) {
      if (String(e.id) === String(entry.id)) {
        q.push({ id: e.id, patch: Object.assign({}, e.patch, entry.patch), ts: entry.ts });
        merged = true;
      } else {
        q.push(e);
      }
    }
    if (!merged) q.push({ id: entry.id, patch: Object.assign({}, entry.patch), ts: entry.ts });
    return q.length > cap ? q.slice(q.length - cap) : q;
  }

  // USB "wedge" scanners type their barcode as one fast burst of keystrokes
  // ending in Enter. Classify a recorded key sequence: printable chars plus a
  // final Enter, with every gap under maxGap (default 80ms - far faster than
  // a human sustains over minLen characters).
  function classifyKeyBurst(keys, opts) {
    const maxGap = (opts && opts.maxGap) || 80;
    const minLen = (opts && opts.minLen) || 3;
    if (!keys || keys.length < 2) return { text: "", isScan: false };
    if (keys[keys.length - 1].key !== "Enter") return { text: "", isScan: false };
    const text = keys
      .filter(function (k) { return k.key && k.key.length === 1; })
      .map(function (k) { return k.key; })
      .join("")
      .trim();
    if (text.length < minLen) return { text: text, isScan: false };
    for (let i = 1; i < keys.length; i++) {
      if (keys[i].t - keys[i - 1].t > maxGap) return { text: text, isScan: false };
    }
    return { text: text, isScan: true };
  }

  // "#98" -> "98": a direct asset-number lookup, so a row with no tag and
  // no serial is still findable. Only an explicit "#<digits>" counts -
  // bare numbers stay unmatched (they could be serial fragments).
  function parseIdQuery(s) {
    const m = String(s || "").trim().match(/^#(\d+)$/);
    return m ? m[1] : null;
  }

  // "39,98,23" (also space/semicolon separated, # optional per token) ->
  // ["39","98","23"]: a BATCH asset-number lookup. Requires 2+ tokens that
  // are ALL numbers - a single bare number is still not a lookup, and any
  // non-numeric token means the user is searching something else.
  function parseIdListQuery(s) {
    const raw = String(s || "").trim();
    if (!raw) return null;
    const tokens = raw.split(/[\s,;]+/).filter(Boolean);
    if (tokens.length < 2) return null;
    const ids = [];
    for (const t of tokens) {
      const m = t.match(/^#?(\d+)$/);
      if (!m) return null;
      ids.push(m[1]);
    }
    return ids;
  }

  // Resolve a scanned/typed code against enriched register rows
  // ({ id, tag, serial, ... } - the listAssetsDetailed shape). "#123" is a
  // direct asset-id lookup; anything else is cleaned (vendor barcode
  // prefixes stripped) and matched case-insensitively against Tag or
  // Serial, both sides trimmed. Returns the row or null.
  function findAssetByCode(items, rawCode) {
    const raw = String(rawCode || "").trim();
    if (!raw) return null;
    const idHit = parseIdQuery(raw);
    if (idHit) {
      for (const it of items || []) {
        if (String(it.id) === idHit) return it;
      }
      return null;
    }
    const clean = cleanScanInput(raw).toLowerCase();
    if (!clean) return null;
    // Two passes, tags first. Checking tag-then-serial per item let the array
    // order decide the winner: placeholder tags are currently used as serials
    // on some kit (XL-171's serial is "XL-94"), so scanning XL-94 could open
    // XL-171 instead of the asset actually tagged XL-94. A tag is the label on
    // the asset, so it wins; serial is only consulted when no tag matches.
    for (const it of items || []) {
      if (String(it.tag || "").toLowerCase().trim() === clean) return it;
    }
    for (const it of items || []) {
      if (String(it.serial || "").toLowerCase().trim() === clean) return it;
    }
    // Phone/tablet boxes carry an IMEI barcode: last resort after tag/serial.
    const imei = normalizeImei(clean);
    if (/^\d{15}$/.test(imei)) {
      for (const it of items || []) {
        if (normalizeImei(it.imei) === imei) return it;
      }
    }
    return null;
  }

  // People/offboarding over enriched register rows ({ id, employee, ... }):
  // group by trimmed, case-insensitive employee name (blank names skipped).
  // Returns [{ name, count, ids }] sorted by count desc, then name.
  function groupPeopleEnriched(items) {
    const map = new Map();
    for (const it of items || []) {
      const raw = String((it && it.employee) || "").trim();
      if (!raw) continue;
      const k = raw.toLowerCase();
      if (!map.has(k)) map.set(k, { name: raw, count: 0, ids: [] });
      const g = map.get(k);
      g.count++;
      g.ids.push(String(it.id));
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }

  // Columns the history view diffs between two item versions, as
  // [internal/display-ish name, label]. fieldV() tolerates the display-name
  // variants Graph may return for each.
  const HISTORY_FIELDS = [
    ["Title", "Tag"],
    ["SerialNumber", "Serial"],
    ["Asset", "Asset Type"],
    ["Model", "Model"],
    ["Department", "Department"],
    ["EmployeeName", "Employee"],
    ["Status", "Status"],
    ["Location", "Location"],
    ["Region", "Region"],
    ["Condition", "Condition"],
    ["LastVerified", "Last Verified"],
    ["LastVerifiedBy", "Verified By"],
  ];

  // Diff two item field snapshots: returns [{key, label, from, to}] for
  // tracked columns whose value changed (blank vs missing both read as "").
  // key is the normalized name - callers treat a diff where every key is
  // lastverified/lastverifiedby as "just a verification scan".
  function diffFields(prev, next) {
    const out = [];
    for (const pair of HISTORY_FIELDS) {
      const from = fieldV(prev || {}, pair[0]);
      const to = fieldV(next || {}, pair[0]);
      const fs = from === undefined || from === null ? "" : String(from);
      const ts = to === undefined || to === null ? "" : String(to);
      if (fs !== ts) out.push({ key: pair[0].toLowerCase(), label: pair[1], from: fs || "N/A", to: ts || "N/A" });
    }
    return out;
  }

  // People/offboarding view: group cached items by Employee Name
  // (case-insensitive, trimmed; blank names skipped). Returns
  // [{name, count}] sorted by count desc, then name.
  function groupEmployees(items) {
    const map = new Map();
    for (const it of items || []) {
      const raw = String(fieldV(it.fields || {}, "Employee Name") || "").trim();
      if (!raw) continue;
      const k = raw.toLowerCase();
      if (!map.has(k)) map.set(k, { name: raw, count: 0 });
      map.get(k).count++;
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }

  // All items assigned to one employee (same normalization as
  // groupEmployees, so a chip from the list always finds its rows).
  function assetsOfEmployee(items, name) {
    const n = String(name || "").trim().toLowerCase();
    if (!n) return [];
    return (items || []).filter(
      (it) =>
        String(fieldV(it.fields || {}, "Employee Name") || "")
          .trim()
          .toLowerCase() === n,
    );
  }

  // ---------- CSV assembly (pure) ----------
  // Every cell is quoted, so a comma, quote or newline inside a model or an
  // employee name cannot shift columns. Rows are CRLF-terminated because
  // that is what Excel expects. columns: [[header, key or fn(row)], ...]
  const CSV_Q = String.fromCharCode(34);
  const CSV_TICK = String.fromCharCode(39);
  const CSV_RISKY = [String.fromCharCode(61), String.fromCharCode(43), String.fromCharCode(45), String.fromCharCode(64), String.fromCharCode(9), String.fromCharCode(13)];
  const CSV_EOL = String.fromCharCode(13, 10);
  function csvCell(v) {
    let cell = v === null || v === undefined ? "" : String(v);
    // Formula injection: a cell opening with = + - @ or a control character is
    // executed by Excel and Sheets. Model and employee names are hand-typed,
    // so prefix an apostrophe to neutralise it. Same guard the dashboard
    // export has always had (summary/app.js csvCell).
    if (CSV_RISKY.indexOf(cell.charAt(0)) > -1) cell = CSV_TICK + cell;
    return CSV_Q + cell.split(CSV_Q).join(CSV_Q + CSV_Q) + CSV_Q;
  }
  function toCsv(rows, columns) {
    const cols = columns || [];
    const head = cols.map(function (c) { return csvCell(c[0]); }).join(",");
    const body = (rows || []).map(function (r) {
      return cols.map(function (c) {
        const pick = c[1];
        return csvCell(typeof pick === "function" ? pick(r) : (r || {})[pick]);
      }).join(",");
    });
    return [head].concat(body).join(CSV_EOL);
  }

  return {
    g,
    escapeHtml,
    statusColor,
    normKey,
    fieldV,
    cleanScanInput,
    matchFields,
    collectCandidates,
    levenshtein,
    suggestMatch,
    filterHistory,
    mergeItems,
    enqueueWrite,
    classifyKeyBurst,
    diffFields,
    groupEmployees,
    assetsOfEmployee,
    parseIdQuery,
    parseIdListQuery,
    findAssetByCode,
    groupPeopleEnriched,
    STATUS_CHOICES,
    LOCATION_CHOICES,
    REGION_CHOICES,
    ASSET_TYPE_CHOICES,
    findDuplicateSerials,
    PLACEHOLDER_SERIALS,
    isPlaceholderSerial,
    findSerialCollision,
    isImeiType,
    normalizeImei,
    imeiProblem,
    findImeiCollision,
    canonicalSpelling,
    csvCell,
    toCsv,
  };
});
