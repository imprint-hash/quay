// node test.js : checks what may be shared and how ships are counted, with a fake Open Waters.
const assert = require("assert"), { create, shareable, toRecord } = require("./openwaters");
const f = (mmsi, source, nav, min, extra = {}) => ({ geometry: { coordinates: [4, 52] }, properties: { mmsi, source, nav_status: nav, type: 70, length: 200, sog: 0, name: "SHIP " + mmsi, position_at: new Date(Date.now() - min * 60e3).toISOString(), ...extra } });
const km = () => 0, port = { code: "X", lat: 52, lon: 4, radiusKm: 10 };
(async () => {
  for (const s of ["udp:abc", "station:ed25519:x", "barentswatch", "digitraffic"]) assert(shareable({ source: s }), s);
  for (const s of ["aishub", "aisstream", "", "unknown", "stationary", "aishub:udp"]) assert(!shareable({ source: s }), s);
  assert.equal(toRecord({ properties: { mmsi: 12 } }), null);
  const passed = []; let reply;
  global.fetch = async (u, o) => { assert(o.headers["User-Agent"]); return reply(u); };
  const ok = (features) => () => ({ ok: true, status: 200, json: async () => ({ features }) });
  const ow = create({ userAgent: "t/1", ports: [port], km, onShareable: (r) => passed.push(r.mmsi) });
  reply = ok([f(111111111, "aishub", 1, 30), f(222222222, "udp:a", 1, 20), f(333333333, "aishub", 1, 300)]);
  await ow.pollPort(port);
  assert.deepEqual(passed, ["222222222"]);                                      // AISHub ship is counted, not shared
  assert.deepEqual(ow.area("X").ships.map((s) => s.mmsi), ["111111111", "222222222"]);   // 5 h old report dropped
  assert(!JSON.stringify(ow.area("X")).includes('"lat"'));                      // no positions kept from the area query
  const first = ow.since("111111111", "X"); reply = ok([f(111111111, "aishub", 1, 0)]); await ow.pollPort(port);
  assert.equal(ow.since("111111111", "X"), first);                              // the wait keeps its start
  reply = ok([f(111111111, "aishub", 0, 0, { sog: 9 })]); await ow.pollPort(port); assert.equal(ow.since("111111111", "X"), null);
  assert.equal(await ow.lookup("SHIP 111111111".replace("SHIP ", "ZED ")), 0);  // AISHub-only ship: nothing shared
  assert.equal(await ow.lookup("IMO 9839430"), 0);
  reply = () => ({ ok: false, status: 429, headers: { get: () => "120" } }); await ow.pollPort(port);
  assert(ow.st.pausedUntil > Date.now() + 100e3);                               // backs off when told to
  let called = false; reply = () => { called = true; }; await ow.pollPort(port); assert(!called);
  console.log("all checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
