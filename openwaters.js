// Third feed: Open Waters AIS (openwaters.io), used within its published terms.
// - Port counts use every source: a count of waiting ships is a derived figure, credited to the sources.
// - A single ship's position is only passed on when its source allows that (Norway, Finland, volunteer
//   receivers). AISHub positions are never passed on, only counted.
"use strict";
require("net").setDefaultAutoSelectFamilyAttemptTimeout?.(2000);   // slow links need longer than 250 ms to connect
const API = "https://ais.openwaters.io/v1/vessels";
const SHAREABLE = /^(udp|station|barentswatch|kystverket|digitraffic)(:|$)/;
const CREDIT = "Open Waters AIS (openwaters.io/ais); AISHub contributors (aishub.net); AIS data from the Norwegian Coastal Administration under NLOD 2.0, delivered by BarentsWatch; Fintraffic / digitraffic.fi, CC BY 4.0; Open Waters AIS volunteer database, ODbL 1.0";
const FRESH = 2 * 3600e3;

function creditFor(source) {
  const s = String(source || "").split(":")[0];
  if (s === "digitraffic") return "Fintraffic / digitraffic.fi, CC BY 4.0";
  if (s === "barentswatch" || s === "kystverket") return "Data delivered by BarentsWatch; AIS data from the Norwegian Coastal Administration under NLOD 2.0";
  return "Contains information from the Open Waters AIS volunteer database, available under the Open Database License (ODbL) 1.0";
}

function toRecord(f) {
  const p = f.properties || {}, [lon, lat] = f.geometry?.coordinates || [];
  const posAt = Date.parse(p.position_at || p.seen || "");
  if (!/^\d{9}$/.test(String(p.mmsi)) || lat == null || !Number.isFinite(posAt)) return null;
  return { mmsi: String(p.mmsi), name: p.name || null, imo: p.imo ? String(p.imo) : null, callsign: p.callsign || null, destination: p.destination || null,
    shipType: p.type ?? null, length: p.length || null, lat, lon, sog: p.sog ?? null, cog: p.cog ?? null, heading: p.heading ?? null, nav: p.nav_status ?? null,
    posAt: Math.min(posAt, Date.now()), source: p.source || "" };
}
const shareable = (r) => SHAREABLE.test(r.source);

function create({ userAgent, ports, km, onShareable, everyMs = 20 * 60e3, log = console.log }) {
  const areas = new Map();       // port code -> { at, ships: [...] }
  const anchored = new Map();    // mmsi -> { since, seen, port }
  const st = { polls: 0, errors: 0, lastAt: 0, lastError: null, pausedUntil: 0 };

  async function get(qs) {
    if (Date.now() < st.pausedUntil) throw new Error("paused after a rate limit");
    const res = await fetch(`${API}?${qs}`, { headers: { "User-Agent": userAgent }, signal: AbortSignal.timeout(15000) });
    if (res.status === 429) { st.pausedUntil = Date.now() + 1000 * Math.min(3600, Number(res.headers.get("retry-after")) || 60); throw new Error("rate limited"); }
    if (!res.ok) throw new Error("HTTP " + res.status);
    return ((await res.json()).features || []).map(toRecord).filter(Boolean);
  }

  async function pollPort(p) {
    const dLat = p.radiusKm / 111, dLon = p.radiusKm / (111 * Math.cos(p.lat * Math.PI / 180));
    const box = [p.lat - dLat, p.lon - dLon, p.lat + dLat, p.lon + dLon].map((x) => x.toFixed(4)).join(",");
    try {
      const now = Date.now(), list = await get("bbox=" + box);
      const near = list.filter((r) => now - r.posAt < FRESH && km(p.lat, p.lon, r.lat, r.lon) <= p.radiusKm);
      for (const r of near) {
        const a = anchored.get(r.mmsi);
        if (r.nav === 1 && !(r.sog >= 1)) { if (!a || a.port !== p.code) anchored.set(r.mmsi, { since: r.posAt, seen: now, port: p.code }); else a.seen = now; }
        else if (a) anchored.delete(r.mmsi);
        if (shareable(r)) onShareable(r);
      }
      // Kept in memory for counting only.
      areas.set(p.code, { at: now, ships: near.map(({ mmsi, nav, shipType, length, posAt }) => ({ mmsi, nav, shipType, length, posAt })) });
      st.polls++; st.lastAt = now;
    } catch (e) { st.errors++; st.lastError = `${p.code}: ${e.message}${e.cause ? " (" + (e.cause.code || e.cause.message) + ")" : ""}`; }
  }

  let i = 0, stopped = false;
  async function loop() {
    if (stopped) return;
    await pollPort(ports[i++ % ports.length]);
    if (i % ports.length === 0) for (const [k, a] of anchored) if (Date.now() - a.seen > 6 * 3600e3) anchored.delete(k);
    // The first round is quicker, but stays under the 20 area queries a minute allowed without a token.
    setTimeout(loop, i < ports.length ? 4500 : Math.max(4500, everyMs / ports.length)).unref?.();
  }

  const asked = new Map();       // query -> time, so one ship is looked up at most once a minute
  async function lookup(q) {
    const raw = String(q || "").trim(), digits = (raw.match(/(?<!\d)\d{9}(?!\d)/) || [])[0];
    const name = raw.replace(/^(MV|M\/V|MS|M\/S|SS|MT|M\/T)\s+/i, "");
    if (!digits && (name.length < 2 || /^\W*(IMO\W*)?\d+$/i.test(name))) return 0;   // IMO search is not open to us
    const key = digits || name.toUpperCase();
    if (Date.now() - (asked.get(key) || 0) < 60e3) return 0;
    if (asked.size > 2000) asked.clear();
    asked.set(key, Date.now());
    const list = await get(digits ? "mmsi=" + digits : "q=" + encodeURIComponent(name));
    let n = 0; for (const r of list) if (shareable(r)) { onShareable(r); n++; }
    return n;
  }

  return { start: loop, stop: () => { stopped = true; }, pollPort, lookup, st, credit: CREDIT,
    area: (code) => { const a = areas.get(code); return a && Date.now() - a.at < 2.5 * everyMs ? a : null; },
    since: (mmsi, code) => { const a = anchored.get(mmsi); return a && a.port === code ? a.since : null; },
    dump: () => [...anchored], restore: (x) => { for (const [k, v] of x || []) if (Date.now() - v.seen < 6 * 3600e3) anchored.set(k, v); } };
}
module.exports = { create, creditFor, shareable, toRecord };
