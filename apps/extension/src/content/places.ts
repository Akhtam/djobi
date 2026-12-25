/**
 * Matches a place the way a candidate writes it ("San Francisco, CA") to the way a location search
 * lists it ("San Francisco, California, United States").
 */

/** Short forms by the full name a list uses. Two-letter codes read as US states and provinces. */
const SHORT_FORMS: Record<string, string> = {
  ...Object.fromEntries(
    (
      'al alabama|ak alaska|az arizona|ar arkansas|ca california|co colorado|ct connecticut|' +
      'de delaware|dc district of columbia|fl florida|ga georgia|hi hawaii|id idaho|il illinois|' +
      'in indiana|ia iowa|ks kansas|ky kentucky|la louisiana|me maine|md maryland|' +
      'ma massachusetts|mi michigan|mn minnesota|ms mississippi|mo missouri|mt montana|' +
      'ne nebraska|nv nevada|nh new hampshire|nj new jersey|nm new mexico|ny new york|' +
      'nc north carolina|nd north dakota|oh ohio|ok oklahoma|or oregon|pa pennsylvania|' +
      'ri rhode island|sc south carolina|sd south dakota|tn tennessee|tx texas|ut utah|' +
      'vt vermont|va virginia|wa washington|wv west virginia|wi wisconsin|wy wyoming|' +
      'ab alberta|bc british columbia|mb manitoba|nb new brunswick|nl newfoundland and labrador|' +
      'ns nova scotia|on ontario|pe prince edward island|qc quebec|sk saskatchewan'
    )
      .split('|')
      .map((entry) => [entry.slice(0, 2), entry.slice(3)]),
  ),
  us: 'united states',
  usa: 'united states',
  uk: 'united kingdom',
  uae: 'united arab emirates',
};

/** The comma-separated parts of a place, without case, accents or periods, in full. */
function partsOf(place: string): string[] {
  return place
    .normalize('NFD')
    .replace(/[\u0300-\u036f.]/g, '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => (index > 0 ? (SHORT_FORMS[part] ?? part) : part));
}

const cityName = (part: string) => part.replace(/ city$/, '');

/**
 * Whether `listed` is the place `written` names: the same city, in every region `written` states.
 * A city alone is never enough, since most names are shared.
 */
export function samePlace(written: string, listed: string): boolean {
  const [city, ...regions] = partsOf(written);
  const [listedCity, ...listedRegions] = partsOf(listed);
  if (!city || !listedCity || regions.length === 0) return false;
  return (
    cityName(city) === cityName(listedCity) &&
    regions.every((region) => listedRegions.includes(region))
  );
}
