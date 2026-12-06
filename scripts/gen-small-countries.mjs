// Builds src/smallCountries.json: countries present in world-atlas 1:50m but
// too small to appear in the 1:110m map (Singapore, Luxembourg, Malta …),
// each reduced to one point (centre of its largest ring) so the Travel map
// can draw it as a dot. Re-run after upgrading world-atlas:
//   node scripts/gen-small-countries.mjs
import { readFileSync, writeFileSync } from "fs";
import { feature } from "topojson-client";

const load = (f) => JSON.parse(readFileSync(new URL(`../node_modules/world-atlas/${f}`, import.meta.url)));
const fc = (t) => feature(t, t.objects.countries).features;
const key = (f) => (f.id ? String(f.id) : `name:${f.properties.name}`);

// Area on a sphere of Earth's radius (km²), outer ring minus holes. Same
// formula as src/worldmap.ts uses for the drawn countries.
const R = 6371.0088;
const rad = Math.PI / 180;
function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    let [l1, p1] = ring[i], [l2, p2] = ring[i + 1];
    let dl = l2 - l1;
    if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
    sum += dl * rad * (2 + Math.sin(p1 * rad) + Math.sin(p2 * rad));
  }
  return Math.abs((sum * R * R) / 2);
}
const polyArea = (p) => p.reduce((a, r, i) => (i === 0 ? a + ringArea(r) : a - ringArea(r)), 0);

const coarse = new Set(fc(load("countries-110m.json")).map(key));
const out = [];
for (const f of fc(load("countries-50m.json"))) {
  const id = key(f);
  if (coarse.has(id) || id === "010") continue;
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  // Largest outer ring by bounding-box area.
  let best = null, bestArea = -1;
  for (const p of polys) {
    const r = p[0];
    const xs = r.map((c) => c[0]), ys = r.map((c) => c[1]);
    const a = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    if (a > bestArea) { bestArea = a; best = r; }
  }
  const xs = best.map((c) => c[0]), ys = best.map((c) => c[1]);
  out.push({
    id,
    name: f.properties.name,
    lon: +((Math.min(...xs) + Math.max(...xs)) / 2).toFixed(2),
    lat: +((Math.min(...ys) + Math.max(...ys)) / 2).toFixed(2),
    area: Math.round(polys.reduce((a, p) => a + polyArea(p), 0)),
  });
}
out.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(new URL("../src/smallCountries.json", import.meta.url), JSON.stringify(out, null, 0) + "\n");
console.log(out.length, "small countries:", out.map((o) => o.name).join(", "));
