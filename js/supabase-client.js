// Shared Supabase adapter for Xana asset apps.
// Exposes window.XanaSupabase with an API shaped like the old Graph helpers
// ({id, fields:{Title, SerialNumber, ...}}) so app code changes stay minimal.
// Public values only (URL + publishable key) - safe for browsers.
(function () {
  "use strict";

  // On localhost the pages talk to the Docker Supabase from `npm run db:start`
  // (scripts/local-db.mjs), never production. The local key is the Supabase
  // CLI's fixed demo anon key - public and identical on every machine.
  const IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const SUPABASE_URL = IS_LOCAL ? "http://127.0.0.1:55421" : "https://irqrnyixizzorvfmtvag.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = IS_LOCAL
    ? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0"
    : "sb_publishable_cS0GIdneT3Xccuyt0AiHWw_XBuzeBA_";
  const ADMIN_EMAIL = "it@xanalife.com";

  // Supabase column <-> SharePoint field internal name
  const FIELD_TO_COL = {
    Title: "title",
    Asset: "asset_type",
    Model: "model",
    SerialNumber: "serial",
    EmployeeName: "employee",
    Status: "status",
    Location: "location",
    LastVerified: "_lv",
    LastVerifiedBy: "_lvby",
  };
  const COL_TO_FIELD = {
    title: "Title",
    asset_type: "Asset",
    model: "Model",
    serial: "SerialNumber",
    employee: "EmployeeName",
    status: "Status",
    location: "Location",
  };

  // SharePoint field names used by the add/edit forms that live in extra
  const FORM_EXTRA_MAP = {
    Department: "department",
    EmployeeNumber: "employee_number",
    PhoneNumber: "phone_number",
    Imei: "imei",
    Condition: "condition",
    RAM: "ram",
    Region: "region",
    PurchaseDate: "purchase_date",
    PurchasePrice: "purchase_price",
    DateIssued: "date_issued",
    EstimatePending: "estimate_pending",
    WarrantyMonths: "warranty_months",
    PoNumber: "po_number",
    Vendor: "vendor",
  };

  function createClient() {
    if (!window.supabase) {
      throw new Error("supabase-js not loaded - include the CDN script before supabase-client.js");
    }
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }

  // If a user clicks an emailed link and auth FAILS (expired/used token),
  // Supabase lands back with #error=... - surface a friendly hint and clean
  // the URL. Successful-link fragments (#access_token=...) are left alone
  // for supabase-js to consume into a session.
  function sanitizeAuthHash() {
    try {
      if (!location.hash || location.hash.indexOf("#") !== 0) return;
      const params = new URLSearchParams(location.hash.slice(1));
      const err = params.get("error_description") || params.get("error");
      if (!err) return;
      history.replaceState(null, "", location.pathname + location.search);
      const msg = err.indexOf("expired") !== -1 || err.indexOf("invalid") !== -1
        ? "That email link expired or was already used - go to /login and request a fresh code."
        : err;
      sessionStorage.setItem("xana_auth_notice", msg);
      console.warn("[auth]", msg);
    } catch (e) { /* never block boot */ }
  }
  sanitizeAuthHash();

  function popAuthNotice() {
    try {
      const n = sessionStorage.getItem("xana_auth_notice");
      if (n) sessionStorage.removeItem("xana_auth_notice");
      return n;
    } catch (e) { return null; }
  }

  let _client = null;
  function client() {
    if (!_client) _client = createClient();
    return _client;
  }

  // Throw-friendly wrapper that preserves the PostgREST error code (e.g.
  // 23505 unique violation, 42501 RLS, 22P02 bad enum) on err.code so
  // callers can tell permanent rejections from transient failures.
  function sbError(error) {
    const e = new Error("Supabase " + ((error && error.message) || "request failed"));
    if (error && error.code) e.code = String(error.code);
    return e;
  }

  // admin OR super_admin - mirrors the SQL is_admin() in 0016_super_admin.sql.
  function isAdminRole(roles) {
    const r = roles || [];
    return r.includes("admin") || r.includes("super_admin");
  }

  // Friendly text for the two unique indexes (0022 tag, 0030 serial), shared by
  // create and update so an edit cannot surface a raw
  // 'duplicate key value violates unique constraint' string.
  function uniqueViolationError(err, fields) {
    if (!err || err.code !== "23505") return null;
    const msg = String(err.message || "");
    if (/assets_live_serial_unique_idx/i.test(msg)) {
      const serial = fields && fields.SerialNumber ? String(fields.SerialNumber) : "";
      return new Error("Serial Number “" + serial + "” is already in use — open that asset instead of adding it again.");
    }
    if (/assets_live_tag_unique_idx/i.test(msg)) {
      const tag = fields && fields.Title ? String(fields.Title) : "";
      return new Error("Asset Tag “" + tag + "” is already in use — pick a unique tag.");
    }
    return null;
  }

  function fieldsToRow(fields) {
    const row = {};
    const extraPatch = {};
    for (const key of Object.keys(fields || {})) {
      const col = FIELD_TO_COL[key];
      const val = fields[key];
      if (key === "LastVerified") extraPatch.last_verified = val === null ? null : String(val);
      else if (key === "LastVerifiedBy") extraPatch.last_verified_by = val === null ? null : String(val);
      else if (FORM_EXTRA_MAP[key]) extraPatch[FORM_EXTRA_MAP[key]] = val;
      else if (col) {
        if (key === "Title") {
          row.title = val;
          row.asset_tag = val;
        } else row[col] = val;
      }
    }
    if (Object.keys(extraPatch).length) {
      row.extra = extraPatch;
    }
    return row;
  }

  // ---------- Depreciation view model ----------
  // Ported from api/summary.js so the assets app computes book values
  // client-side straight from Supabase rows.
  // Useful-life defaults by type. Types absent here inherit "Other" (3 yrs).
  const USEFUL_LIFE_BY_TYPE = {
    Laptop: 3, Desktop: 4, Tower: 4, CPU: 4, Monitor: 5, Server: 5,
    Printer: 4, Scanner: 4, Tablet: 3, Phone: 3,
    POS: 5, "Cash Drawer": 8, Scale: 8,
    "Speaker/Mic": 5, Router: 5, Switch: 5, UNVR: 5, Camera: 5,
    Keyboard: 3, Mouse: 2, Headset: 3,
    Other: 3, TV: 5,
  };

  // Useful life per type, admin-editable in /admin -> Lists (app_choices
  // .useful_life, migration 0027). Loaded once per page load; a type with no
  // value set falls back to USEFUL_LIFE_BY_TYPE below, so this can be empty
  // and everything still behaves exactly as before.
  let _lifeByChoice = null;   // asset_type -> useful life (only the types that set one)
  let _knownTypes = null;     // every asset_type in the admin list, life or not
  async function loadUsefulLives() {
    if (_lifeByChoice) return _lifeByChoice;
    const map = {};
    const known = {};
    try {
      const { data, error } = await client()
        .from("app_choices")
        .select("value,useful_life")
        .eq("category", "asset_type");
      if (!error) {
        for (const r of data || []) {
          known[r.value] = true;
          const n = parseFloat(r.useful_life);
          if (n > 0) map[r.value] = n;
        }
      }
    } catch (e) { /* offline or column missing - the JS map still covers it */ }
    _lifeByChoice = map;
    _knownTypes = known;
    return map;
  }

  function enrichAsset(row) {
    const extra = row.extra || {};
    const str = (v) => (v === null || v === undefined ? "" : String(v).trim());
    const typeRaw = str(row.asset_type);
    const configured = _lifeByChoice && _lifeByChoice[typeRaw];
    // Known = in the admin list (app_choices.asset_type) or in the built-in
    // map. A type an admin added but left the years box blank for is still
    // known: it must render verbatim and just take the 3-year default, not
    // collapse into "Other" the way it did when only useful_life marked a
    // type as known (ADR-005). Unknown strings still become "Other".
    const type = typeRaw && (_knownTypes && _knownTypes[typeRaw] || USEFUL_LIFE_BY_TYPE[typeRaw]) ? typeRaw : "Other";
    let price = extra.purchase_price === null || extra.purchase_price === undefined || extra.purchase_price === ""
      ? NaN
      : parseFloat(String(extra.purchase_price).replace(/[^0-9.-]/g, ""));
    if (isNaN(price)) price = 0;
    // precedence: this asset's own override > the admin-set life for its type
    // > the built-in map > 3 years
    const ulRaw = extra.useful_life === undefined ? null : parseFloat(extra.useful_life);
    const usefulLife = ulRaw && ulRaw > 0 ? ulRaw : configured || USEFUL_LIFE_BY_TYPE[type] || 3;
    let age = null;
    if (extra.purchase_date) {
      const d = new Date(extra.purchase_date);
      if (!isNaN(d.getTime())) age = Math.max(0, (Date.now() - d.getTime()) / 365.25 / 86400000);
    }
    const annualDep = usefulLife > 0 ? price / usefulLife : 0;
    const accumDep = age !== null && usefulLife > 0 ? Math.min(price, age * annualDep) : 0;
    const bookValue = Math.max(0, price - accumDep);
    const depStatus = age === null ? "No data" : age >= usefulLife ? "Fully depreciated" : "In progress";
    return {
      id: String(row.item_id),
      tag: str(row.asset_tag) || str(row.title),
      // Placeholders ("0000", "-", "n/a", blank) mean "serial not recorded
      // yet", not an identity — normalize them away so duplicate checks,
      // health stats and deep-links agree. The canonical list lives in
      // scanner-app/logic.js (isPlaceholderSerial) and in 0030's index
      // predicate; the inline copy only serves pages that do not load
      // logic.js (summary/index.html).
      serial: (() => {
        const s = str(row.serial);
        const isPlaceholder = window.Xana && window.Xana.isPlaceholderSerial
          ? window.Xana.isPlaceholderSerial(s)
          : ["0000", "-", "n/a"].indexOf(s.toLowerCase()) > -1;
        return isPlaceholder ? "" : s;
      })(),
      model: str(row.model),
      imei: str(extra.imei),
      employee: str(row.employee),
      department: str(extra.department),
      location: str(row.location),
      status: str(row.status),
      type,
      condition: str(extra.condition),
      purchaseDate: extra.purchase_date ? String(extra.purchase_date).slice(0, 10) : "",
      purchasePrice: price,
      usefulLife,
      ageYears: age !== null ? Math.round(age * 100) / 100 : null,
      accumDep: Math.round(accumDep * 100) / 100,
      bookValue: Math.round(bookValue * 100) / 100,
      depStatus,
      lastVerified: str(extra.last_verified),
      estimatePending: extra.estimate_pending === true || extra.estimate_pending === "true",
      imageUrl: str(extra.image_url),
      vendor: str(extra.vendor),
      poNumber: str(extra.po_number),

      warrantyMonths: (() => {
        const w = extra.warranty_months;
        if (w === null || w === undefined || w === "") return null;
        const n = parseFloat(w);
        return isNaN(n) || n <= 0 ? null : n;
      })(),
    };
  }

  async function listAssetsDetailed() {
    // the life map must be in place before enrichAsset runs; both /assets and
    // /dashboard come through here, so one load covers the whole app
    const [{ data, error }] = await Promise.all([
      client()
        .from("assets")
        .select("item_id,title,asset_tag,asset_type,model,serial,employee,status,location,extra")
        .is("deleted_at", null),
      loadUsefulLives(),
    ]);
    if (error) throw sbError(error)
    return (data || []).map(enrichAsset);
  }

  // Recycle bin: soft-deleted assets only
  async function listDeletedAssets() {
    const [{ data, error }] = await Promise.all([
      client()
        .from("assets")
        .select("item_id,title,asset_tag,asset_type,model,serial,employee,status,location,extra,deleted_at")
        .not("deleted_at", "is", null)
        .order("deleted_at", { ascending: false }),
      loadUsefulLives(),
    ]);
    if (error) throw sbError(error)
    return (data || []).map((row) => ({
      ...enrichAsset(row),
      deletedAt: row.deleted_at,
    }));
  }

  // ---------- Portfolio summary ----------
  // Port of api/summary.js computeSummary - runs on enriched items from
  // listAssetsDetailed() so the dashboard needs no server round-trip.
  function computeSummary(items) {
    const it = items || [];
    const sum = (arr, f) => arr.reduce((s, i) => s + f(i), 0);
    const purchaseValue = Math.round(sum(it, (i) => i.purchasePrice) * 100) / 100;
    const bookValue = Math.round(sum(it, (i) => i.bookValue) * 100) / 100;
    const fullyDepreciated = it.filter((i) => i.depStatus === "Fully depreciated").length;
    const pending = it.filter((i) => i.estimatePending);

    const expensedThisYear = it.filter((i) => i.depStatus === "In progress" && i.usefulLife > 0 && i.purchasePrice > 0)
      .reduce((s, i) => s + i.purchasePrice / i.usefulLife, 0);

    const byStatus = {}, byType = {}, byLocation = {}, byDepartment = {};
    for (const i of it) {
      byStatus[i.status || "—"] = (byStatus[i.status || "—"] || 0) + 1;
      byType[i.type] = (byType[i.type] || 0) + 1;
      byLocation[i.location || "Unassigned"] = (byLocation[i.location || "Unassigned"] || 0) + 1;
      byDepartment[i.department && i.department !== "" ? i.department : "—"] =
        (byDepartment[i.department && i.department !== "" ? i.department : "—"] || 0) + 1;
    }

    const replacementDue = it.filter((i) =>
      i.purchasePrice > 0 &&
      (i.depStatus === "Fully depreciated" ||
        (i.ageYears !== null && i.usefulLife > 0 && i.ageYears + 1 >= i.usefulLife)));
    const idleStock = it.filter((i) => i.status === "Available" || (!i.employee && i.status !== "Retired" && i.status !== "Lost"));
    const lostAssets = it.filter((i) => i.status === "Lost");
    const annualDep = it.reduce((s, i) => {
      if (!(i.purchasePrice > 0) || !(i.usefulLife > 0)) return s;
      if (i.ageYears !== null && i.ageYears >= i.usefulLife) return s;
      return s + i.purchasePrice / i.usefulLife;
    }, 0);

    const unverified = it.filter((i) => {
      if (!i.lastVerified) return true;
      const d = new Date(i.lastVerified);
      return isNaN(d.getTime()) || Date.now() - d.getTime() > 90 * 86400000;
    }).length;

    // ---------- Fleet age and refresh ----------
    // Answers the refresh-budget question: how much of the estate is near
    // end of life, where, and what does the next few years cost. Everything
    // here comes off ageYears / usefulLife / purchasePrice, already on each
    // enriched row, so there is no second definition of "old".
    //
    // Two honesty rules, because this feeds a budget:
    //  - an asset with no purchase date has no age and lands in `unknown`
    //    rather than being dropped, so the gap is visible;
    //  - cost is ORIGINAL purchase price, not a replacement estimate, and
    //    assets with no price are counted separately as `missingPrice`.
    const AGE_BANDS = [
      { key: "under50", label: "Under 50% of life" },
      { key: "to80", label: "50 to 80%" },
      { key: "to100", label: "80 to 100%" },
      { key: "over100", label: "Past end of life" },
      { key: "unknown", label: "No purchase date" },
    ];
    const bands = {};
    for (const b of AGE_BANDS) bands[b.key] = { key: b.key, label: b.label, count: 0, cost: 0, book: 0, missingPrice: 0 };
    const thisYear = new Date().getFullYear();
    const forecast = {};   // year -> {count, cost, missingPrice}
    const overdue = { count: 0, cost: 0, missingPrice: 0 };
    const byBranch = {};   // location -> {total, ageing}
    for (const i of it) {
      const life = i.usefulLife > 0 ? i.usefulLife : null;
      const consumed = i.ageYears !== null && i.ageYears !== undefined && life ? i.ageYears / life : null;
      const key = consumed === null ? "unknown"
        : consumed >= 1 ? "over100"
        : consumed >= 0.8 ? "to100"
        : consumed >= 0.5 ? "to80" : "under50";
      const band = bands[key];
      band.count++;
      band.cost += i.purchasePrice > 0 ? i.purchasePrice : 0;
      band.book += i.bookValue || 0;
      if (!(i.purchasePrice > 0)) band.missingPrice++;
      const b = byBranch[i.location || "Unassigned"] || (byBranch[i.location || "Unassigned"] = { total: 0, ageing: 0 });
      b.total++;
      if (key === "to100" || key === "over100") b.ageing++;
      // when does it reach end of life?
      if (consumed !== null && i.purchaseDate) {
        const bought = new Date(i.purchaseDate);
        if (!isNaN(bought.getTime())) {
          const eolYear = bought.getFullYear() + Math.ceil(life);
          if (consumed >= 1) {
            overdue.count++;
            overdue.cost += i.purchasePrice > 0 ? i.purchasePrice : 0;
            if (!(i.purchasePrice > 0)) overdue.missingPrice++;
          } else if (eolYear >= thisYear && eolYear <= thisYear + 3) {
            const y = forecast[eolYear] || (forecast[eolYear] = { year: eolYear, count: 0, cost: 0, missingPrice: 0 });
            y.count++;
            y.cost += i.purchasePrice > 0 ? i.purchasePrice : 0;
            if (!(i.purchasePrice > 0)) y.missingPrice++;
          }
        }
      }
    }
    const round2 = (n) => Math.round(n * 100) / 100;
    for (const k of Object.keys(bands)) { bands[k].cost = round2(bands[k].cost); bands[k].book = round2(bands[k].book); }
    const fleetAge = {
      bands: AGE_BANDS.map((b) => bands[b.key]),
      overdue: { count: overdue.count, cost: round2(overdue.cost), missingPrice: overdue.missingPrice },
      forecast: Object.keys(forecast).map(Number).sort().map((y) => ({
        year: forecast[y].year, count: forecast[y].count,
        cost: round2(forecast[y].cost), missingPrice: forecast[y].missingPrice,
      })),
      byBranch: Object.keys(byBranch).sort().map((loc) => ({
        location: loc, total: byBranch[loc].total, ageing: byBranch[loc].ageing,
      })).sort((a, b) => (b.ageing / b.total) - (a.ageing / a.total)),
      missingPriceTotal: it.filter((i) => !(i.purchasePrice > 0)).length,
      missingDateTotal: bands.unknown.count,
    };

    return {
      generatedAt: new Date().toISOString(),
      totals: {
        total: it.length,
        purchaseValue,
        bookValue,
        confirmedBookValue: Math.round(sum(it.filter((i) => !i.estimatePending), (i) => i.bookValue) * 100) / 100,
        estimatePendingCount: pending.length,
        fullyDepreciated,
        expensedThisYear: Math.round(expensedThisYear * 100) / 100,
        // Two gaps that used to share one number. No purchase date means no
        // age and no depreciation curve; no purchase price means the totals
        // themselves understate the estate. Reporting only the date gap read
        // "healthy" on an estate where 90 of 231 assets had no price.
        missingDate: it.filter((i) => !i.purchaseDate).length,
        missingPrice: it.filter((i) => !(i.purchasePrice > 0)).length,
      },
      finance: {
        annualDepreciation: Math.round(annualDep * 100) / 100,
        replacementDue12mo: replacementDue.length,
        replacementCost12mo: Math.round(sum(replacementDue, (i) => i.purchasePrice) * 100) / 100,
        idleAssets: idleStock.length,
        idleBookValue: Math.round(sum(idleStock, (i) => i.bookValue) * 100) / 100,
        lostAssets: lostAssets.length,
        lostCost: Math.round(sum(lostAssets, (i) => i.purchasePrice) * 100) / 100,
      },
      byStatus, byType, byLocation, byDepartment,
      fleetAge,
      dataHealth: {
        missingSerial: it.filter((i) => !i.serial).length,
        missingTag: it.filter((i) => !i.tag).length,
        // same split as totals: date and price are separate gaps (see there)
        missingDate: it.filter((i) => !i.purchaseDate).length,
        missingPrice: it.filter((i) => !(i.purchasePrice > 0)).length,
        unverified,
      },
      items: it,
    };
  }

  function rowToFields(row) {
    const fields = {};
    if (!row) return fields;
    for (const [col, name] of Object.entries(COL_TO_FIELD)) {
      if (row[col] !== null && row[col] !== undefined) fields[name] = row[col];
    }
    if (row.title !== null && row.title !== undefined && fields.Title === undefined) {
      fields.Title = row.asset_tag != null ? row.asset_tag : row.title;
    }
    const extra = row.extra || {};
    if (extra.last_verified) fields.LastVerified = extra.last_verified;
    if (extra.last_verified_by) fields.LastVerifiedBy = extra.last_verified_by;
    return fields;
  }

  async function listAssets() {
    const { data, error } = await client()
      .from("assets")
      .select("item_id,title,asset_tag,asset_type,model,serial,employee,status,location,extra")
      .is("deleted_at", null)
      .order("item_id", { ascending: true });
    if (error) throw sbError(error)
    return (data || []).map((row) => ({
      id: String(row.item_id),
      fields: rowToFields(row),
    }));
  }

  async function nextItemId() {
    // item_id is TEXT: client-side ORDER BY sorts alphabetically ('99' > '121').
    // Ask the database for numeric max + 1 instead.
    const { data, error } = await client().rpc("next_asset_item_id");
    if (error) throw sbError(error)
    return String(data);
  }

  async function insertAsset(fields) {
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = fieldsToRow(fields);
      row.item_id = await nextItemId();
      const { data, error } = await client().from("assets").insert(row).select("item_id").single();
      if (!error) return { id: String(data.item_id) };
      lastErr = error;
      if (error.code !== "23505") break;
      // 23505 covers every unique index. Only item_id races are worth
      // retrying (someone else took the freshly allocated id); a serial or
      // tag collision (migration 0022/0030) will never succeed on retry, so
      // surface it immediately instead of burning 4 attempts + backoff.
      if (!/item_id|assets_pkey/i.test(String((error && error.message) || ""))) break;
      // unique violation: someone else took that id — small backoff, recompute
      await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
    }
    const err = lastErr || new Error("insert failed");
    // Translate the raw Postgres constraint failure into something actionable
    // at the single save choke point (covers single + bundle inserts, and the
    // scan-miss flow, which all come through here).
    const friendly = uniqueViolationError(err, fields);
    if (friendly) throw friendly;
    throw sbError(err);
  }

  // Single write path for every asset change — edit, bin, restore. One
  // update_asset call commits the column patch and the extra merge together
  // (migration 0040); the old two-step (merge RPC, then a PostgREST PATCH)
  // could leave the extra half durable while telling the caller it failed.
  //   row    - DB column names, e.g. {status:"Available"} / {deleted_at:null}
  //   fields - the caller's SharePoint-named patch, used only for the friendly
  //            23505 tag/serial messages; pass null to let 23505 through raw.
  async function writeAsset(id, row, fields) {
    const p_extra = row.extra && Object.keys(row.extra).length ? row.extra : {};
    delete row.extra;
    const { data, error } = await client().rpc("update_asset", {
      p_item_id: String(id),
      p_row: row,
      p_extra,
    });
    if (error) {
      const friendly = fields ? uniqueViolationError(error, fields) : null;
      if (friendly) throw friendly;
      // The database's own 23514 (value not in the admin list) and 42501 (not
      // allowed to edit / only an admin may bin) messages are already written
      // for the user; everything else gets the "Supabase …" wrapper.
      if (error.code === "23514" || error.code === "42501") throw new Error(String(error.message || "Change refused"));
      throw sbError(error)
    }
    // updated:0 is the old 204-with-no-rows case — a refused write or an
    // item_id that is not there, which the UI used to report as "Saved ✓".
    if (!data || !Number(data.updated)) {
      throw new Error("Nothing was saved — your role cannot edit assets, or this asset no longer exists.");
    }
    return { ok: true };
  }

  async function updateAsset(id, patch) {
    return writeAsset(id, fieldsToRow(patch), patch);
  }

  // Soft delete — moves to recycle bin (restorable). The outbox/audit
  // triggers fire on UPDATE too, so the mirror sees it like any change.
  // Admin-only since 0036: the guard trigger refuses a non-admin transition of
  // deleted_at (0020 only covered the hard delete path).
  async function deleteAsset(id) {
    return writeAsset(id, { deleted_at: new Date().toISOString() }, null);
  }

  async function restoreAsset(id) {
    try {
      return await writeAsset(id, { deleted_at: null }, null);
    } catch (e) {
      if (e && e.code === "23505" && /assets_live_tag_unique_idx/i.test(String(e.message || ""))) {
        throw new Error("Can't restore: that asset tag has been reissued to another asset since this one was binned. Re-tag one of them first.");
      }
      throw e;
    }
  }

  async function purgeAsset(id) {
    const { data, error } = await client().from("assets").delete().eq("item_id", String(id)).select("item_id");
    if (error) throw sbError(error)
    if (!data || !data.length) throw new Error("Nothing was deleted — only an administrator can delete an asset, and the row must still exist.");
    return { ok: true };
  }

  // ---------- Auth (email OTP) ----------
  async function sendOtp(email, opts) {
    // Invite-only: never mint accounts from the public sign-in form.
    // Optional emailRedirectTo keeps the ?next= intent through magic links.
    const options = { shouldCreateUser: false };
    if (opts && opts.emailRedirectTo) options.emailRedirectTo = opts.emailRedirectTo;
    const { error } = await client().auth.signInWithOtp({
      email: String(email || "").trim(),
      options,
    });
    if (error) throw error;
    return { sent: true };
  }
  async function signInWithPassword(email, password) {
    const { data, error } = await client().auth.signInWithPassword({
      email: String(email || "").trim(),
      password: String(password || ""),
    });
    if (error) throw new Error(error.message);
    return { user: data.user };
  }

  async function getSession() {
    const { data } = await client().auth.getSession();
    return data && data.session ? data.session : null;
  }

  // ---------- Roles ----------
  async function myRoles() {
    // One retry: a transient network blip must not bounce a signed-in user
    // to /login. Persistent failure still degrades to "no roles".
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { data, error } = await client().from("user_roles").select("role");
        if (!error) return (data || []).map((r) => r.role);
      } catch (e) { /* retry then give up */ }
      if (attempt === 0) await new Promise((res) => setTimeout(res, 400));
    }
    return [];
  }

  async function landingFor() {
    const roles = await myRoles();
    if (isAdminRole(roles)) return "/dashboard";
    if (roles.includes("scanner")) return "/assets";
    if (roles.includes("asset_viewer")) return "/assets";
    if (roles.includes("dashboard_viewer")) return "/dashboard";
    return "";
  }

  // Hide nav links the current user holds no role for.
  function applyRoleNav(roles) {
    const r = roles || [];
    const allow = {
      "/assets": r.includes("scanner") || r.includes("asset_viewer") || isAdminRole(r),
      "/dashboard": r.includes("dashboard_viewer") || isAdminRole(r),
      "/admin": isAdminRole(r),
    };
    document.querySelectorAll('a[href]').forEach((a) => {
      const href = (a.getAttribute("href") || "").split(/[?#]/)[0];
      if (!(href in allow)) return;
      if (!allow[href]) a.style.display = "none";
    });
  }

  async function currentUserEmail() {
    const s = await getSession();
    return s && s.user ? String(s.user.email || "").toLowerCase() : "";
  }

  async function signOut() {
    await client().auth.signOut();
  }

  // ---------- Forced password change (manual-password onboarding) ----------
  // Error-safe on purpose: a failed read logs and returns false, because a
  // transient profiles hiccup must never lock someone out of the app. Every
  // page that shows app content calls this once after auth — consulting it
  // only on the password sign-in branch let a temporary password survive a
  // magic-link arrival or an already-open session.
  async function needsPasswordChange() {
    try {
      const s = await getSession();
      if (!s || !s.user) return false;
      const { data, error } = await client()
        .from("profiles")
        .select("must_change_password")
        .eq("id", s.user.id)
        .single();
      if (error) throw error;
      return !!(data && data.must_change_password);
    } catch (e) {
      console.warn("[auth] could not read must_change_password:", (e && e.message) || e);
      return false;
    }
  }

  async function completePasswordChange(newPassword) {
    const { error } = await client().auth.updateUser({ password: newPassword });
    if (error) throw error;
    const s = await getSession();
    if (!s || !s.user) throw new Error("Not signed in");
    const { error: perr } = await client()
      .from("profiles")
      .update({ must_change_password: false })
      .eq("id", s.user.id);
    if (perr) throw perr;
  }

  // ---------- Asset images (Supabase Storage) ----------
  async function uploadAssetImage(itemId, dataUrl, fileName) {
    const s = String(dataUrl || "");
    const m = s.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!m) return null;
    const mime = m[1] || "image/jpeg";
    const base64 = m[3] || "";
    if (!base64) return null;
    const path = itemId + "/" + (fileName || "asset.jpg").replace(/[^\w.\-]+/g, "_");
    // Decode base64 directly — fetch(data:) is blocked by CSP connect-src.
    const bin = atob(base64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const blob = new Blob([u8], { type: mime });
    const up = await client().storage.from("asset-images").upload(path, blob, {
      contentType: blob.type || "image/jpeg",
      upsert: true,
    });
    if (up.error) throw new Error(up.error.message);
    const pub = client().storage.from("asset-images").getPublicUrl(path);
    return pub && pub.data ? pub.data.publicUrl : null;
  }
  // ---------- IT documents (Supabase Storage, admin-only write) ----------
  // Flat bucket, no per-item subfolders (unlike asset-images) -- these are
  // general reference forms, not tied to one asset. Write is gated by
  // is_admin() at the RLS level (0025_it_documents_storage.sql); the bucket is
  // private, so every read is a 1-hour signed URL (an unsigned getPublicUrl
  // link 400s).
  async function listItDocuments() {
    const { data, error } = await client().storage.from("it-documents").list("", { sortBy: { column: "created_at", order: "desc" } });
    if (error) throw new Error(error.message);
    const files = (data || []).filter((f) => f.id);
    if (!files.length) return [];
    // One bulk sign for the whole folder — N calls would be N round trips —
    // and the response keeps the order of the paths it was given.
    const signed = await client().storage.from("it-documents").createSignedUrls(files.map((f) => f.name), 3600);
    if (signed.error) throw new Error(signed.error.message);
    const urlByName = new Map((signed.data || []).map((s) => [s.path, s.signedUrl || null]));
    const failed = files.filter((f) => !urlByName.get(f.name)).length;
    if (failed) console.warn("[documents] " + failed + " of " + files.length + " could not be signed");
    return files.map((f) => {
      const url = urlByName.get(f.name) || null;
      return {
        name: f.name,
        size: f.metadata && f.metadata.size,
        updatedAt: f.updated_at,
        url,
        // kept as the same signed link: admin's documents table reads
        // publicUrl, and a stale getPublicUrl value would now be a dead URL
        publicUrl: url,
      };
    });
  }
  async function uploadItDocument(file) {
    const path = Date.now() + "_" + file.name.replace(/[^\w.\-]+/g, "_");
    const up = await client().storage.from("it-documents").upload(path, file, { contentType: file.type || "application/octet-stream" });
    if (up.error) throw new Error(up.error.message);
    return path;
  }
  async function deleteItDocument(path) {
    const del = await client().storage.from("it-documents").remove([path]);
    if (del.error) throw new Error(del.error.message);
  }

  // Persist an image URL onto the asset's extra jsonb so the detail card can
  // show it without re-uploading. Server side: asset_extra_merge keeps the
  // rest of the blob untouched (migration 0010).
  async function attachAssetImage(itemId, url) {
    if (!itemId || !url) return { ok: false };
    const { error } = await client().rpc("asset_extra_merge", {
      p_item_id: String(itemId),
      p_patch: { image_url: String(url) },
    });
    if (error) throw sbError(error);
    return { ok: true };
  }

  // Remove an asset's photo: delete the file from Storage, then null the URL
  // key so the detail card hides the thumb. The merge (||) keeps a JSON null
  // and str() maps it to "" — no migration needed. RLS: Storage delete needs
  // scanner/admin (0021); the row merge needs asset UPDATE rights.
  async function deleteAssetImage(itemId, imageUrl) {
    if (!itemId) return { ok: false };
    let paths = [];
    const m = String(imageUrl || "").match(/\/asset-images\/(.+?)([?#].*)?$/);
    if (m) paths = [decodeURIComponent(m[1])];
    else {
      const listed = await client().storage.from("asset-images").list(String(itemId));
      if (listed.error) throw new Error(listed.error.message);
      paths = (listed.data || []).filter((f) => f.id).map((f) => String(itemId) + "/" + f.name);
    }
    if (paths.length) {
      const del = await client().storage.from("asset-images").remove(paths);
      if (del.error) throw new Error(del.error.message);
    }
    const { error } = await client().rpc("asset_extra_merge", {
      p_item_id: String(itemId),
      p_patch: { image_url: null },
    });
    if (error) throw sbError(error);
    return { ok: true };
  }


  // ---------- Presence heartbeat ----------
  // touch_last_seen() is SECURITY DEFINER and stamps only the caller's own
  // profiles row, so no RLS change is needed. Pages call
  // startPresenceHeartbeat() once after auth: it stamps immediately, then
  // every 5 min while the tab is visible. Failures stay silent — presence
  // must never interrupt the app.
  let _presenceTimer = null;
  async function touchLastSeen() {
    try {
      const { error } = await client().rpc("touch_last_seen");
      if (error) throw error;
      return { ok: true };
    } catch (_) {
      return { ok: false };
    }
  }
  function startPresenceHeartbeat() {
    if (_presenceTimer) return;
    touchLastSeen();
    _presenceTimer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") touchLastSeen();
    }, 5 * 60 * 1000);
  }

  // ---------- Asset events (issues / repairs / transfers / maintenance) ----------
  async function listAssetEvents(itemId) {
    const { data, error } = await client()
      .from("asset_events")
      .select("id,event_type,event_date,description,cost,resolved,created_by,created_at")
      .eq("item_id", String(itemId))
      .order("event_date", { ascending: false })
      .limit(100);
    if (error) throw sbError(error)
    return data || [];
  }

  async function addAssetEvent(itemId, { type, description, cost, resolved }) {
    const email = await currentUserEmail();
    const { data, error } = await client()
      .from("asset_events")
      .insert({
        item_id: String(itemId),
        event_type: type,
        description: String(description || "").trim(),
        cost: cost === "" || cost === null || cost === undefined ? null : Number(cost),
        // only an issue can stay open; everything else is a completed happening
        resolved: type === "issue" ? resolved === true : true,
        created_by: email || null,
      })
      .select("id")
      .single();
    if (error) throw sbError(error)
    return { id: data.id };
  }

  // Close an open issue (RLS: scanner/admin, same as logging one)
  async function resolveAssetEvent(eventId) {
    const { error } = await client()
      .from("asset_events")
      .update({ resolved: true })
      .eq("id", eventId);
    if (error) throw sbError(error)
    return true;
  }

  async function setEventResolved(eventId, resolved) {
    const { error } = await client()
      .from("asset_events")
      .update({ resolved: !!resolved })
      .eq("id", eventId);
    if (error) throw sbError(error)
    return { ok: true };
  }

  // Auto-transfer log: called whenever employee/location changes on an asset.
  async function logTransfer(itemId, what, fromVal, toVal) {
    try {
      await addAssetEvent(itemId, {
        type: "transfer",
        description: what + ": " + (fromVal || "(none)") + " → " + (toVal || "(none)"),
      });
    } catch (e) { /* transfer logging must never block the edit itself */ }
  }

  // ---------- People, check-out and check-in (0042) ----------
  // The database raises plain-language messages ("XL-1 is already checked
  // out - check it in first"); pass them through without the Supabase prefix.
  function plainError(error) {
    const e = new Error((error && error.message) || "Request failed");
    if (error && error.code) e.code = String(error.code);
    return e;
  }

  async function listPeople() {
    const { data, error } = await client()
      .from("people")
      .select("id,full_name,email,department,office,job_title,active,source,updated_at")
      .order("full_name");
    if (error) throw plainError(error);
    return data || [];
  }

  async function addPerson({ fullName, email, department }) {
    const { data, error } = await client()
      .from("people")
      .insert({ full_name: String(fullName || "").trim(), email: String(email || "").trim() || null, department: department || null, source: "manual" })
      .select("id,full_name,email,department,office,job_title,active,source")
      .single();
    if (error) throw plainError(error.code === "23505" ? { message: "Someone already has that email address" } : error);
    return data;
  }

  async function updatePerson(id, patch) {
    const { error } = await client().from("people").update(patch).eq("id", id);
    if (error) throw plainError(error.code === "23505" ? { message: "Someone already has that email address" } : error);
    return true;
  }

  async function deletePerson(id) {
    const { error } = await client().from("people").delete().eq("id", id);
    if (error) throw plainError(error.code === "23503" ? { message: "This person has check-out history, so they can't be deleted. Mark them as left instead." } : error);
    return true;
  }

  // Every open assignment, keyed by asset item_id, with its check-out's
  // acceptance state. One small query per register load.
  async function listOpenAssignments() {
    const { data, error } = await client()
      .from("asset_assignments")
      .select("id,item_id,checkout_id,person_id,person_name,checked_out_at,checked_out_by,condition_out,accessories_out,due_back,notes_out,checkouts(accept_status,accepted_at,accepted_name,dispute_note,email,emails_sent,last_email_at,email_error)")
      .is("checked_in_at", null);
    if (error) throw plainError(error);
    const map = new Map();
    for (const r of data || []) map.set(String(r.item_id), r);
    return map;
  }

  async function checkoutAssets({ personId, itemIds, condition, accessories, dueBack, notes, requestAcceptance }) {
    const { data, error } = await client().rpc("checkout_assets", {
      p_person_id: personId,
      p_item_ids: itemIds.map(String),
      p_condition: condition || null,
      p_accessories: accessories || [],
      p_due_back: dueBack || null,
      p_notes: notes || null,
      p_request_acceptance: requestAcceptance !== false,
    });
    if (error) throw plainError(error);
    return data;   // {checkout_id, accept_status, email, assets}
  }

  async function checkinAssets({ itemIds, condition, returned, wiped, notes, status }) {
    const { data, error } = await client().rpc("checkin_assets", {
      p_item_ids: itemIds.map(String),
      p_condition: condition || null,
      p_returned: returned === undefined ? null : returned,
      p_wiped: wiped === undefined ? null : wiped,
      p_notes: notes || null,
      p_status: status || "Available",
    });
    if (error) throw plainError(error);
    return data;   // [{item_id, tag, from, missing[], damaged, had_assignment}]
  }

  // POST to one of our own /api functions with the signed-in user's token.
  async function callApi(path, body) {
    const s = await getSession().catch(() => null);
    if (!s) throw new Error("Session expired - sign in again");
    const r = await fetch(path, {
      method: "POST",
      headers: { Authorization: "Bearer " + s.access_token, "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || "HTTP " + r.status); e.status = r.status; e.body = d; throw e; }
    return d;
  }

  // Emails the acceptance link (when email is set up) and returns it either way.
  const sendAcceptance = (checkoutId, opts) => callApi("/api/checkout", { action: "send", checkoutId, email: !(opts && opts.email === false) });
  const syncPeopleFromM365 = () => callApi("/api/checkout", { action: "sync_people" });
  const previewAlert = () => callApi("/api/alerts", { action: "preview" });
  const sendAlertNow = () => callApi("/api/alerts", { action: "send" });

  window.XanaSupabase = {
    ADMIN_EMAIL,
    listPeople,
    addPerson,
    updatePerson,
    deletePerson,
    listOpenAssignments,
    checkoutAssets,
    checkinAssets,
    sendAcceptance,
    syncPeopleFromM365,
    previewAlert,
    sendAlertNow,
    FIELD_TO_COL,
    COL_TO_FIELD,
    FORM_EXTRA_MAP,
    client,
    fieldsToRow,
    rowToFields,
    enrichAsset,
    listAssets,
    listAssetsDetailed,
    computeSummary,
    insertAsset,
    updateAsset,
    deleteAsset,
    restoreAsset,
    purgeAsset,
    listDeletedAssets,
    sendOtp,
    signInWithPassword,
    getSession,
    myRoles,
    isAdminRole,
    landingFor,
    applyRoleNav,
    currentUserEmail,
    popAuthNotice,
    signOut,
    needsPasswordChange,
    completePasswordChange,
    uploadAssetImage,
    attachAssetImage,
    deleteAssetImage,
    touchLastSeen,
    startPresenceHeartbeat,
    listItDocuments,
    uploadItDocument,
    deleteItDocument,
    listAssetEvents,
    addAssetEvent,
    resolveAssetEvent,
    setEventResolved,
    logTransfer,
  };
})();
