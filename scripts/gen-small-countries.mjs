// Builds src/smallCountries.json: countries present in world-atlas 1:50m but
// too small to appear in the 1:110m map (Singapore, Malta, Monaco …), with
// their real 1:50m outlines, so the Travel map can draw them as shapes that
// become clickable once zoomed in. Re-run after upgrading world-atlas:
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
  // Real 1:50m outline, coordinates rounded to ~100 m to keep the file small.
  const r3 = (v) => Math.round(v * 1000) / 1000;
  out.push({
    id,
    name: f.properties.name,
    area: Math.round(polys.reduce((a, p) => a + polyArea(p), 0)),
    polys: polys.map((p) => p.map((ring) => ring.map(([x, y]) => [r3(x), r3(y)]))),
  });
}
out.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(new URL("../src/smallCountries.json", import.meta.url), JSON.stringify(out, null, 0) + "\n");
console.log(out.length, "small countries");
