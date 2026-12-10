import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { Feature, Geometry, Position } from "geojson";
import world from "world-atlas/countries-110m.json";
import codes from "i18n-iso-countries/codes.json";
import zh from "i18n-iso-countries/langs/zh.json";
import en from "i18n-iso-countries/langs/en.json";
import small from "./smallCountries.json";
import type { Lang } from "./types";

/**
 * World map for the Travel module, bundled so it works offline.
 *
 * Shapes: Natural Earth 1:110m via world-atlas, plus the real 1:50m outlines
 * of the ~60 states too small for 1:110m (Singapore, Malta, Monaco …), so
 * they can be clicked once zoomed in. Drawn in the
 * Natural Earth projection, with Antarctica dropped and the map cropped to
 * 84°N … 58°S.
 *
 * A country's id is its ISO 3166 numeric code ("276" = Germany); the three
 * shapes without one (N. Cyprus, Somaliland, Kosovo) use "name:<name>".
 */

export interface MapCountry {
  id: string;
  /** Localised display name. */
  name: string;
  /** SVG path data in map units. */
  d: string;
  /** A state too small for the 1:110m set, drawn from its 1:50m outline. */
  small?: boolean;
  /** Area in km² (on a sphere; outlines are simplified, so approximate). */
  area: number;
}

const TOP_LAT = 84;
const BOTTOM_LAT = -58;
const SCALE = 180 / Math.PI;
/**
 * Central meridian. 150°E is the layout of Chinese world maps: Asia in the
 * middle, the Pacific undivided, the Americas on the right; the map is cut
 * at 30°W, in the Atlantic.
 */
const CENTER_LON = 150;

/** Natural Earth I projection (Šavrič et al.), in roughly degree-sized units. */
function natEarth(lon: number, lat: number): [number, number] {
  const l = (lon * Math.PI) / 180;
  const p = (lat * Math.PI) / 180;
  const p2 = p * p;
  const p4 = p2 * p2;
  const x = l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4)));
  const y = p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4)));
  return [x * SCALE, -y * SCALE];
}

const [HALF_W] = natEarth(180, 0);
const [, Y_TOP] = natEarth(0, TOP_LAT);
const [, Y_BOTTOM] = natEarth(0, BOTTOM_LAT);
export const MAP_VIEWBOX = `${(-HALF_W).toFixed(1)} ${Y_TOP.toFixed(1)} ${(2 * HALF_W).toFixed(1)} ${(Y_BOTTOM - Y_TOP).toFixed(1)}`;

type NameTable = Record<string, string | string[]>;
const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Everyday English names where the data's first form is the official long
 * one ("People's Republic of China" would sort under P).
 */
const EN_SHORT: Record<string, string> = {
  CN: "China",
  CG: "Congo",
  CD: "DR Congo",
  GM: "Gambia",
  VA: "Vatican City",
  IR: "Iran",
  MK: "North Macedonia",
  PS: "Palestine",
  RU: "Russia",
  TZ: "Tanzania",
  US: "United States",
  FK: "Falkland Islands",
  CC: "Cocos Islands",
  MF: "Saint Martin",
  SX: "Sint Maarten",
};

let shapes: Array<{
  id: string;
  fallback: string;
  alpha2: string | null;
  d: string;
  small?: boolean;
  area: number;
}> | null = null;

const EARTH_R = 6371.0088;
const RAD = Math.PI / 180;

/** Spherical area of one ring, km² (unsigned). */
function ringArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [l1, p1] = ring[i];
    const [l2, p2] = ring[i + 1];
    let dl = l2 - l1;
    if (dl > 180) dl -= 360;
    else if (dl < -180) dl += 360;
    sum += dl * RAD * (2 + Math.sin(p1 * RAD) + Math.sin(p2 * RAD));
  }
  return Math.abs((sum * EARTH_R * EARTH_R) / 2);
}

function areaOf(geom: Geometry): number {
  const polys: Position[][][] =
    geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
  let a = 0;
  for (const poly of polys) poly.forEach((ring, i) => (a += i === 0 ? ringArea(ring) : -ringArea(ring)));
  return a;
}

function ringPath(ring: Position[], shift: number, digits: number): string {
  return (
    "M" +
    ring
      .map(([lon, lat]) => {
        const [x, y] = natEarth(lon - CENTER_LON + shift, lat);
        return `${x.toFixed(digits)},${y.toFixed(digits)}`;
      })
      .join("L") +
    "Z"
  );
}

/**
 * Rings that cross the map's seam (Greenland at 30°W; Russia and Fiji in
 * the data's own ±180° cut) would otherwise draw a line across the whole
 * map. Unwrap the longitudes so the ring stays continuous, then draw it once
 * more shifted by 360° for the part hanging off the edge; the SVG viewBox
 * clips both copies at the map border.
 */
/** `digits`: 1 (≈10 km) is plenty for the world view; small states need 3. */
function pathOf(geom: Geometry, digits = 1): string {
  const polys: Position[][][] =
    geom.type === "Polygon"
      ? [geom.coordinates]
      : geom.type === "MultiPolygon"
        ? geom.coordinates
        : [];
  let d = "";
  for (const poly of polys) {
    for (const raw of poly) {
      const ring: Position[] = [];
      let offset = 0;
      let prev: number | null = null;
      for (const [lon, lat] of raw) {
        if (prev !== null) {
          if (lon - prev > 180) offset -= 360;
          else if (prev - lon > 180) offset += 360;
        }
        prev = lon;
        ring.push([lon + offset, lat]);
      }
      // Re-centre on CENTER_LON: move the whole ring by whole turns so its
      // middle lies on the map, then add copies for any part past the seam.
      const lons = ring.map((pt) => pt[0] - CENTER_LON);
      const mid = (Math.min(...lons) + Math.max(...lons)) / 2;
      const turn = -360 * Math.round(mid / 360);
      const min = Math.min(...lons) + turn;
      const max = Math.max(...lons) + turn;
      d += ringPath(ring, turn, digits);
      if (max > 180) d += ringPath(ring, turn - 360, digits);
      if (min < -180) d += ringPath(ring, turn + 360, digits);
    }
  }
  return d;
}

function buildShapes() {
  const numToAlpha2 = new Map<string, string>();
  for (const row of codes as string[][]) numToAlpha2.set(row[2], row[0]);

  const topo = world as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>;
  const fc = feature(topo, topo.objects.countries) as unknown as {
    features: Array<Feature<Geometry, { name: string }> & { id?: string }>;
  };
  const list = fc.features
    .filter((f) => f.id !== "010") // Antarctica
    .map((f) => {
      const name = f.properties?.name ?? "?";
      const id = f.id ? String(f.id) : `name:${name}`;
      return {
        id,
        fallback: name,
        alpha2: f.id ? numToAlpha2.get(String(f.id)) ?? null : null,
        d: pathOf(f.geometry),
        area: areaOf(f.geometry),
      };
    });
  // One China: Taiwan is drawn and lit as part of China, not as its own
  // country. Its outline is appended to China's path and its entry dropped.
  const china = list.find((c) => c.id === CHINA);
  const taiwan = list.find((c) => c.id === TAIWAN);
  if (china && taiwan) {
    china.d += taiwan.d;
    china.area += taiwan.area;
  }

  // Small states missing at 1:110m (Singapore, Malta, Monaco …), from
  // src/smallCountries.json (see scripts/gen-small-countries.mjs). Hong Kong
  // and Macao are part of China; the Siachen Glacier is not a country.
  const smalls = (small as Array<{ id: string; name: string; area: number; polys: Position[][][] }>)
    .filter((c) => !SKIP_SMALL.includes(c.id) && !c.id.startsWith("name:"))
    .map((c) => ({
      id: c.id,
      fallback: c.name,
      alpha2: numToAlpha2.get(c.id) ?? null,
      d: pathOf({ type: "MultiPolygon", coordinates: c.polys }, 3),
      small: true,
      area: c.area,
    }));
  return [...list.filter((c) => c.id !== TAIWAN), ...smalls];
}

const CHINA = "156";
const TAIWAN = "158";
const SKIP_SMALL = ["344", "446"]; // Hong Kong, Macao

/** Old data may hold Taiwan's own id; it now counts as China. */
export function normaliseCountryId(id: string): string {
  return id === TAIWAN ? CHINA : id;
}

/** Typing a name inside China (Taiwan, Hong Kong, Macao) picks China. */
const CHINA_ALIASES = ["台湾", "臺灣", "中国台湾", "taiwan", "香港", "hong kong", "澳门", "澳門", "macao", "macau"];

const cache: Partial<Record<Lang, MapCountry[]>> = {};

/** All drawable countries, names in `lang`, sorted by name. */
export function mapCountries(lang: Lang): MapCountry[] {
  const hit = cache[lang];
  if (hit) return hit;
  if (!shapes) shapes = buildShapes();
  const table = ((lang === "cn" ? zh : en) as { countries: NameTable }).countries;
  const list = shapes.map((s) => ({
    id: s.id,
    name:
      (s.alpha2 && ((lang === "en" && EN_SHORT[s.alpha2]) || pick(table[s.alpha2]))) ||
      s.fallback,
    d: s.d,
    small: s.small,
    area: s.area,
  }));
  list.sort((a, b) => a.name.localeCompare(b.name, lang === "cn" ? "zh" : "en"));
  cache[lang] = list;
  return list;
}

export function countryName(lang: Lang, id: string): string {
  return mapCountries(lang).find((c) => c.id === id)?.name ?? id;
}

/** Look up a country by the name typed into the picker (exact, then prefix). */
export function findCountry(lang: Lang, typed: string): MapCountry | null {
  const q = typed.trim().toLowerCase();
  if (!q) return null;
  const all = mapCountries(lang);
  if (CHINA_ALIASES.some((a) => a.toLowerCase() === q)) {
    return all.find((c) => c.id === CHINA) ?? null;
  }
  return (
    all.find((c) => c.name.toLowerCase() === q) ??
    all.find((c) => c.name.toLowerCase().startsWith(q)) ??
    null
  );
}
