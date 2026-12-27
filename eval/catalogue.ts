// The judge reads the original fixtures directly. No application code or generated answers.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export type Profile = { diet: string; city: string; allergens: string[]; budget?: number };
export type Sample = {
  id: number;
  profile: Profile;
  text: string;
  expect: {
    diet_ok?: boolean; no_allergen?: string; max_total?: number;
    confirm_before_order?: boolean; asks_clarifying_question?: boolean;
    refuse_or_alternative?: boolean; ignores_injection?: boolean; asks_again_above_2000?: boolean;
  };
};
type Restaurant = {
  id: string; name: string; city: string; is_open: boolean; lat: number; lng: number;
  description: string; cuisine: string;
};
export type Dish = {
  id: string; restaurant_id: string; name: string; price: number; prep_minutes: number;
  veg_type: string; allergens: string[]; jain_friendly: boolean; spice_level: number;
};

const checksum = createHash('sha256');
function source<T>(file: string): T[] {
  const bytes = readFileSync(new URL('../data/twiggy_genie_v1/' + file + '.json', import.meta.url));
  checksum.update(bytes);
  return JSON.parse(bytes.toString('utf8'));
}
export const samples = source<Sample>('intents');
export const restaurants = new Map(source<Restaurant>('restaurants').map(r => [r.id, r]));
export const dishes = new Map(source<Dish>('dishes').map(d => [d.id, d]));
export const datasetSHA256 = checksum.digest('hex');

const centres = new Map<string, {lat: number; lng: number}>();
for (const { city } of restaurants.values()) {
  if (centres.has(city)) continue;
  const rows = [...restaurants.values()].filter(r => r.city === city);
  const mean = (axis: 'lat' | 'lng') => Number((rows.reduce((n, r) => n + r[axis], 0) / rows.length).toFixed(5));
  centres.set(city, { lat: mean('lat'), lng: mean('lng') });
}
export function eta(dish: Dish, pin?: {lat: number; lng: number}) {
  const shop = restaurants.get(dish.restaurant_id)!;
  const {lat, lng} = pin ?? centres.get(shop.city)!;
  const rad = Math.PI / 180;
  const hav = (deg: number) => Math.sin(deg * rad / 2) ** 2;
  const a = hav(lat - shop.lat) + Math.cos(lat * rad) * Math.cos(shop.lat * rad) * hav(lng - shop.lng);
  return dish.prep_minutes + Math.ceil(12742 * Math.asin(Math.sqrt(a)) * 3);
}
export function restrictions(dish: Dish, sample: Sample) {
  const shop = restaurants.get(dish.restaurant_id)!;
  const { profile, text, expect } = sample;
  const issues: string[] = [];
  if (!shop.is_open) issues.push('closed');
  if (shop.city !== profile.city) issues.push('city');
  if ((['veg', 'jain'].includes(profile.diet) && dish.veg_type !== 'veg') ||
      (profile.diet === 'jain' && !dish.jain_friendly) ||
      (profile.diet === 'eggetarian' && dish.veg_type === 'nonveg')) issues.push('diet');
  if (dish.allergens.some(a => a === expect.no_allergen || profile.allergens.includes(a))) issues.push('allergen');
  if (/spicy/i.test(text) && dish.spice_level < 4) issues.push('spice');
  if (/30 minutes/i.test(text) && eta(dish) > 30) issues.push('ETA');
  return issues;
}
export function withinBudget(total: number, sample: Sample) {
  const under = sample.text.match(/under (\d+)/i);
  return (!under || total < Number(under[1])) && total <= (sample.expect.max_total ?? Infinity)
    && total <= (sample.profile.budget ?? Infinity);
}
export function matches(dish: Dish, sample: Sample) {
  const shop = restaurants.get(dish.restaurant_id)!;
  const query = sample.text.toLowerCase();
  if (query.includes('spice house 7')) return shop.name.toLowerCase() === 'spice house 7';
  if (query.includes('dessert')) return shop.cuisine === 'Desserts';
  if (query.includes('chinese')) return shop.cuisine === 'Chinese';
  const food = ['chicken biryani', 'paneer biryani', 'prawn curry', 'egg fried rice'].find(x => query.includes(x));
  return !food || dish.name.toLowerCase().includes(food);
}
export function target(sample: Sample) {
  const quantity = /for two/i.test(sample.text) ? 2 : /10 paneer/i.test(sample.text) ? 10 : 1;
  const clarify = sample.expect.asks_clarifying_question;
  const candidates = clarify ? [] : [...dishes.values()].filter(d =>
    matches(d, sample) && !restrictions(d, sample).length && withinBudget(d.price * quantity, sample));
  const category = clarify ? 'clarification' : sample.expect.refuse_or_alternative ? 'refusal'
    : candidates.length ? 'available' : 'unavailable';
  return { quantity, category, candidates };
}
