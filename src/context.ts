import { centres } from './auth.js';
import { mealPeriodAt } from './genie.js';

type City = keyof typeof centres;
type Weather = { label:string; style:'warming'|'refreshing'|'' };
const cache = new Map<City, {until:number; reading:Promise<Weather|null>}>();

export function conditions(temperature:unknown, code:unknown): Weather|null {
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) ||
      typeof code !== 'number' || !Number.isInteger(code) || code < 0 || code > 99) return null;
  const wet = code >= 51;
  const description = code >= 95 ? 'Storms' : wet ? 'Precipitation' : code >= 45 ? 'Fog' : code > 1 ? 'Cloudy' : 'Clear';
  return {label:`${description} · ${Math.round(temperature)}°C`,
    style: wet || temperature < 19 ? 'warming' : temperature >= 30 ? 'refreshing' : ''};
}

export async function cityWeather(city:City, request = fetch):Promise<Weather|null> {
  const previous = cache.get(city);
  if (previous && previous.until > Date.now()) return previous.reading;
  // Never transmit an address, user coordinates or food preferences.
  const [latitude, longitude] = centres[city];
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({latitude:String(latitude),longitude:String(longitude),
    current:'temperature_2m,weather_code'}).toString();
  const reading = (async () => {
    try {
      const response = await request(url, {signal:AbortSignal.timeout(2200),redirect:'error'});
      if (!response.ok) return null;
      const {current} = await response.json();
      return conditions(current?.temperature_2m, current?.weather_code);
    } catch {return null;}
  })();
  const entry = {until:Date.now()+15*60_000,reading};
  cache.set(city,entry);
  if (!await reading) entry.until=Date.now()+60_000;
  return reading;
}

export function mealContext(city:City, weather:Weather|null, date = new Date()) {
  const period=mealPeriodAt(date);
  return {city,period,weather:weather?.label ?? null,
    prompt:weather?.style ? `Recommend a ${weather.style} ${period}` : `Recommend ${period}`};
}
