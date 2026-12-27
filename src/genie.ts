import {
  appendContextDelta, buildSessionSummary, formatAllergyConfirmation, formatDietConflict, resetClarification, shouldClarify,
  type ContextDelta, type PendingConflict, type QuickAction, type SessionContextSummary,
} from './context/session.js';
import { approvalOverride, confirmed, declined, dishDietConflict, foodKey, inherentAllergen, parseIntent, type Constraints, type Intent } from './genie/intent.js';
import { checkRestrictionsWithModel, extractIntent, localModel, routeIntentWithModel, type ModelInfo } from './genie/model.js';

type Json = Record<string, any>;
type Call = (name: string, input: Json) => Promise<any>;
type Kind = 'message' | 'question' | 'suggestions' | 'preview' | 'approval_required' | 'order' | 'error';

export interface ChatResult {
  reply: string;
  kind: Kind;
  model: ModelInfo;
  reason?: string;
  cart?: Json;
  preview?: Json;
  order?: Json;
  suggestions?: Json[];
  session_context?: SessionContextSummary;
  quick_actions?: QuickAction[];
}

interface Choice {
  id: string;
  name: string;
  restaurantId: string;
  quantity?: number;
}

interface PendingChoice {
  choices: Choice[];
  constraints: Constraints;
  quantity: number;
  acceptYes: boolean;
  replaceId?: string;
}

interface GenieMemory {
  approval?: Json;
  focus?: string;
  choices?: PendingChoice;
  lastOrder?: string;
  lastRestaurantId?: string;
  hinge?: boolean;
  pendingQuantity?: number;
  pendingIntent?: Intent;
  pendingRestrictions?: Constraints;
  sessionAllergens?: string[];
  allergensConfirmed?: boolean;
  unresolvedRestriction?: boolean;
  pendingConflict?: PendingConflict;
  lastClarifiedKey?: string;
  clarifyCount?: number;
  lastShown?: { id: string; name: string }[];
  rejectedDishes?: string[];
  lastAction?: string;
  recentTurns?: { u: string; a: string }[];
  contextDeltas?: ContextDelta[];
  turnCounter?: number;
}

const rupees = new Intl.NumberFormat('en-IN');
const money = (amount: number) => `₹${rupees.format(amount)}`;
const dishId = (dish: Json) => dish.dish_id ?? dish.id;
const getRows = (cart?: Json): Json[] => Array.isArray(cart?.items) ? cart.items : [];
const profileAllergens = (profile: Json): string[] => Array.isArray(profile.allergens) ? profile.allergens : [];

type MealPeriod = 'breakfast' | 'lunch' | 'dinner';
const istHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' });
const mealDishes: Record<MealPeriod, RegExp> = {
  breakfast: /\b(?:idli|dosa|poha|upma|vada|paratha)\b/i,
  lunch: /\b(?:bowl|thali|rice|salad|khichdi|paratha)\b/i,
  dinner: /\b(?:biryani|curry|dal|thali|noodles|kadhi|masala|bhature)\b/i,
};

export function mealPeriodAt(date: Date): MealPeriod {
  const hour = Number(istHour.format(date));
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  return 'dinner';
}

function requestedMealPeriod(text: string): MealPeriod | undefined {
  if (!/\b(?:recommend(?:ations?)?|suggest(?:ions?)?|ideas?|what (?:should|can|could) i (?:eat|order|have|get))\b/i.test(text)) return;
  const named = /\b(breakfast|lunch|dinner)\b/i.exec(text)?.[1].toLowerCase() as MealPeriod | undefined;
  return named ?? (/\b(?:meal|food|right now|now|today|warming|refreshing)\b/i.test(text) ? mealPeriodAt(new Date()) : undefined);
}

function constraintsFor(saved: Json | undefined, update: Constraints = {}): Constraints {
  const previous: Constraints = {};
  if (saved) {
    previous.diet = saved.diet ?? (saved.veg_only ? 'veg' : undefined);
    previous.budget = saved.budget ?? saved.max_price;
    previous.strict_budget = saved.strict_budget;
    previous.min_spice = saved.min_spice;
    previous.max_spice = saved.max_spice;
    previous.max_eta_minutes = saved.max_eta_minutes;
    if (Array.isArray(saved.exclude_allergens)) previous.exclude_allergens = saved.exclude_allergens;
  }
  const merged: Constraints = Object.fromEntries(Object.entries({ ...previous, ...update }).filter(([, value]) => value !== undefined));
  if (previous.exclude_allergens || update.exclude_allergens) {
    merged.exclude_allergens = [...new Set([...(previous.exclude_allergens ?? []), ...(update.exclude_allergens ?? [])])];
  }
  if (previous.diet === 'jain' && update.diet !== 'jain') merged.diet = 'jain';
  if (previous.diet === 'veg' && update.diet === 'eggetarian') merged.diet = 'veg';
  return merged;
}

function searchArgs(constraints: Constraints, quantity: number): Json {
  const { budget, strict_budget: strict, ...filters } = constraints;
  const args: Json = { ...filters, quantity, limit: 12 };
  if (budget !== undefined) args.max_price = Math.max(0, budget - (strict ? 1 : 0));
  return args;
}

function applyRemainingBudget(args: Json, profile: Json, cart?: Json, replacingTotal = 0) {
  if (!cart || !Number.isFinite(cart.total)) return;
  const savedCap = Number.isFinite(profile.budget) ? profile.budget : Infinity;
  const cap = Math.min(savedCap, args.max_price ?? Infinity);
  if (Number.isFinite(cap)) args.max_price = Math.max(0, cap - cart.total + replacingTotal);
}

function flatten(search: Json): Json[] {
  if (!Array.isArray(search.restaurants)) return [];
  return search.restaurants.flatMap((restaurant: Json) => (restaurant.dishes ?? []).map((dish: Json) => ({
    ...dish,
    dish_id: dishId(dish),
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    restaurant_rating: restaurant.rating,
  })));
}

function safeChoices(rows: Json[], quantity: number): Json[] {
  const unique = new Map<string, Json>();
  for (const row of rows) if (!unique.has(dishId(row))) unique.set(dishId(row), row);
  return [...unique.values()].slice(0, 4).map(row => ({ ...row, quantity, total: row.price * quantity }));
}

function lineText(row: Json, quantity: number) {
  const price = Number(row.price ?? row.unit_price);
  const total = price * quantity;
  const name = quantity > 1 ? `${quantity} × ${row.name}` : row.name;
  const where = row.restaurant_name ? ` from ${row.restaurant_name}` : '';
  const timing = Number.isFinite(row.eta_minutes) ? ` · ${row.eta_minutes} min` : '';
  return `${name}${where} · ${money(total)}${timing}`;
}

function eligibilityText(dish: Json, profile: Json, constraints: Constraints) {
  const facts: string[] = [];
  if (dish.jain_friendly) facts.push('Jain-friendly');
  else if (dish.diet === 'veg') facts.push('Vegetarian');
  if (Number.isFinite(dish.rating)) facts.push(`${dish.rating}★`);
  if (Number.isFinite(dish.spice_level)) facts.push(`spice ${dish.spice_level}/5`);
  if (Number.isFinite(dish.prep_minutes) && Number.isFinite(dish.travel_minutes)) {
    facts.push(`${dish.prep_minutes} min prep + ${dish.travel_minutes} min travel`);
  }
  if (Array.isArray(dish.allergens)) {
    const excluded = [...new Set([...profileAllergens(profile), ...(constraints.exclude_allergens ?? [])])];
    facts.push(dish.allergens.length ? `listed allergens: ${dish.allergens.join(', ').replaceAll('_', ' ')}` : 'no allergens listed');
    const absent = excluded.filter(allergen => !dish.allergens.includes(allergen));
    if (absent.length && dish.allergens.length) facts.push(`no ${absent.join(', ').replaceAll('_', ' ')} listed`);
  }
  return facts.join(' · ');
}

function selectedChoice(text: string, pending?: PendingChoice, explicitIndex?: number) {
  if (!pending) return undefined;
  if (explicitIndex && explicitIndex >= 1 && explicitIndex <= pending.choices.length) {
    return pending.choices[explicitIndex - 1];
  }
  const clean = foodKey(text).replace(/^(?:i ll take|i will take|pick|choose|select|add|order|get|the|option|number)\s+/, '').replace(/\s+(?:one|please)$/, '');
  const numbers: Record<string, number> = {
    '1': 0, first: 0, pehla: 0, '2': 1, second: 1, dusra: 1, '3': 2, third: 2, teesra: 2, '4': 3, fourth: 3,
  };
  if (/^\d{1,2}$/.test(clean)) return pending.choices[Number(clean) - 1];
  if (numbers[clean] !== undefined) return pending.choices[numbers[clean]];
  const matched = pending.choices.filter(choice => clean === choice.id.toLowerCase() || clean === foodKey(choice.name));
  if (matched.length === 1) return matched[0];
  if (confirmed(text) && pending.acceptYes && pending.choices.length === 1) return pending.choices[0];
  return undefined;
}

function resolveLine(rows: Json[], target: string | undefined, focus?: string) {
  const key = target && foodKey(target);
  if (key && !/^(?:it|that|this|the dish|the item|one|them)$/.test(key)) {
    const ids = rows.filter(row => dishId(row)?.toLowerCase() === key);
    if (ids.length === 1) return ids[0];
    const exact = rows.filter(row => foodKey(row.name) === key);
    if (exact.length === 1) return exact[0];
    const possible = rows.filter(row => ` ${foodKey(row.name)} `.includes(` ${key} `));
    return possible.length === 1 ? possible[0] : undefined;
  }
  const focused = rows.find(row => dishId(row) === focus);
  return focused ?? (rows.length === 1 ? rows[0] : undefined);
}

function publicPreview(preview: Json) {
  const { confirmation_id: _confirmationId, ...visible } = preview;
  return visible;
}

function failureCode(result: Json): string {
  return result.error?.code ?? result.code ?? 'TOOL_UNAVAILABLE';
}

function validNumber(value: number | undefined, low: number, high: number) {
  return value === undefined || (Number.isInteger(value) && value >= low && value <= high);
}

function rememberRestrictions(memory: GenieMemory, intent: Intent): string[] {
  const updates = { ...intent.constraints };
  if (!validNumber(updates.budget, 1, 100000)) {
    delete updates.budget;
    delete updates.strict_budget;
  }
  if (!validNumber(updates.max_eta_minutes, 1, 1440)) delete updates.max_eta_minutes;
  if (intent.lessSpicy) delete updates.max_spice;
  const prior = memory.pendingRestrictions;
  if (updates.min_spice !== undefined && prior?.max_spice !== undefined && updates.min_spice > prior.max_spice) updates.max_spice = 5;
  if (updates.max_spice !== undefined && prior?.min_spice !== undefined && updates.max_spice < prior.min_spice) updates.min_spice = 0;
  const addedAllergens: string[] = [];
  if (updates.exclude_allergens?.length) {
    const existing = new Set(memory.sessionAllergens ?? []);
    for (const allergen of updates.exclude_allergens) {
      if (!existing.has(allergen)) {
        existing.add(allergen);
        addedAllergens.push(allergen);
      }
    }
    memory.sessionAllergens = [...existing];
    if (addedAllergens.length) memory.allergensConfirmed = false;
  }
  if (Object.keys(updates).length) memory.pendingRestrictions = constraintsFor(prior, updates);
  return addedAllergens;
}

function hasNewRestrictions(stored: Constraints, desired: Constraints) {
  return (Object.keys(desired) as (keyof Constraints)[]).some(key => key === 'exclude_allergens'
    ? desired.exclude_allergens?.some(allergen => !stored.exclude_allergens?.includes(allergen))
    : desired[key] !== stored[key]);
}

function combineMealConstraints(stored: Constraints, remembered: Constraints, explicit: Constraints, sessionAllergens: string[] = []): Constraints {
  const combined = constraintsFor(stored, remembered);
  if (sessionAllergens.length) {
    combined.exclude_allergens = [...new Set([...(combined.exclude_allergens ?? []), ...sessionAllergens])];
  }
  if (explicit.budget !== undefined) {
    combined.budget = explicit.budget;
    combined.strict_budget = explicit.strict_budget;
  } else if (stored.budget !== undefined && remembered.budget !== undefined) {
    const storedCeiling = stored.budget - Number(Boolean(stored.strict_budget));
    const rememberedCeiling = remembered.budget - Number(Boolean(remembered.strict_budget));
    if (storedCeiling < rememberedCeiling) {
      combined.budget = stored.budget;
      combined.strict_budget = stored.strict_budget;
    }
  }
  return combined;
}

function eligibleUsualLine(line: Json, quantity: number, constraints: Constraints, profile: Json, cart: Json) {
  if (!Array.isArray(line.allergens) || !validNumber(quantity, 1, 50)) return false;
  const excluded = [...profileAllergens(profile), ...(constraints.exclude_allergens ?? [])];
  if (line.allergens.some((allergen: string) => excluded.includes(allergen))) return false;
  const diet = line.diet ?? line.veg_type;
  if ((constraints.diet === 'veg' && diet !== 'veg') || (constraints.diet === 'jain' && (diet !== 'veg' || !line.jain_friendly)) ||
      (constraints.diet === 'eggetarian' && diet === 'nonveg')) return false;
  if (line.spice_level < (constraints.min_spice ?? 0) || line.spice_level > (constraints.max_spice ?? 5)) return false;
  if (line.eta_minutes > (constraints.max_eta_minutes ?? Infinity)) return false;
  if (cart.restaurant?.id && cart.restaurant.id !== line.restaurant_id) return false;
  const existingQuantity = getRows(cart).find(row => dishId(row) === dishId(line))?.quantity ?? 0;
  if (existingQuantity + quantity > 50) return false;
  const filters = searchArgs(constraints, quantity);
  applyRemainingBudget(filters, profile, cart);
  return line.price * quantity <= (filters.max_price ?? Infinity);
}

export async function chat(text: string, state: Json, profile: Json, call: Call, meta?: { userKey?: string }): Promise<ChatResult> {
  const memory: GenieMemory = state.genie ??= {};
  let model = localModel;
  let usedCalls = 0;
  const tool = async (name: string, input: Json = {}): Promise<Json> => {
    if (usedCalls >= 6) return { ok: false, code: 'TOOL_LIMIT' };
    usedCalls += 1;
    try {
      const result = await call(name, input);
      return result && typeof result === 'object' ? result : { ok: false, code: 'TOOL_UNAVAILABLE' };
    } catch {
      return { ok: false, code: 'TOOL_UNAVAILABLE' };
    }
  };
  const t = (en: string, hi: string) => memory.hinge ? hi : en;
  const userTurnText = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').slice(0, 85) : '';
  let pendingDelta: Record<string, unknown> = {};
  let pendingClear: string[] = [];
  let pendingDeltaConflict: string | null = null;
  const reply = (kind: Kind, body: string, data: Partial<ChatResult> = {}): ChatResult => {
    memory.lastAction = kind;
    const shown = data.suggestions?.length
      ? data.suggestions.slice(0, 4).map(row => ({ id: dishId(row), name: String(row.name ?? '') }))
      : data.preview?.cart?.items?.length
        ? data.preview.cart.items.slice(0, 4).map((row: Json) => ({ id: dishId(row), name: String(row.name ?? '') }))
        : undefined;
    if (shown?.length) memory.lastShown = shown;
    if (userTurnText && kind !== 'error') {
      const compactReply = body.replace(/\s+/g, ' ').slice(0, 85);
      memory.recentTurns = [...(memory.recentTurns ?? []), { u: userTurnText, a: compactReply }].slice(-2);
      if (Object.keys(pendingDelta).length || pendingClear.length || shown?.length || pendingDeltaConflict) {
        appendContextDelta(memory, {
          ch: pendingDelta,
          ...(pendingClear.length ? { clr: pendingClear } : {}),
          ...(shown?.length ? { shown: shown.map((s: { name: string }) => s.name) } : {}),
          ...(pendingDeltaConflict ? { conflict: pendingDeltaConflict } : {}),
        }, 5);
      }
    }
    return { kind, reply: body, model, session_context: buildSessionSummary(memory, profile), ...data };
  };
  const question = (body: string, data: Partial<ChatResult> = {}) => reply('question', body, data);

  function issue(result: Json, cart?: Json): ChatResult {
    const code = failureCode(result);
    const details = result.error?.details ?? result.details ?? result;
    const budget = details.budget ?? details.max_total ?? details.limit;
    const total = details.total ?? details.proposed_total;
    const shortfall = details.shortfall;
    const messages: Record<string, string> = {
      EMPTY_CART: t('Your cart is empty. What would you like to order?', 'Cart abhi khali hai. Kya order karna hai?'),
      ALLERGEN_CONFLICT: t('This cart conflicts with your allergen exclusions. Which item should I remove or replace?', 'Cart mein excluded allergen hai. Kaunsi item hataun ya swap karun?'),
      DIET_CONFLICT: t('This item conflicts with your dietary settings. Would you like a different dish?', 'Yeh dish saved diet se match nahi karti. Koi aur dish chahiye?'),
      BUDGET_EXCEEDED: Number.isFinite(budget) && Number.isFinite(total)
        ? t(`That would total ${money(total)}${Number.isFinite(shortfall) ? `, ${money(shortfall)} over` : ` against`} your ${money(budget)} limit. Would you like a smaller quantity or a cheaper dish?`, `Total ${money(total)} hoga, aur limit ${money(budget)} hai. Quantity kam karein ya sasti dish dekhein?`)
        : t('That change exceeds your budget. Would you like a smaller quantity or a cheaper dish?', 'Yeh change budget se bahar hai. Quantity kam karein ya sasti dish dekhein?'),
      ETA_EXCEEDED: 'This cart cannot meet your delivery time limit. Would you like faster options?',
      SPICE_CONFLICT: 'This cart does not match the requested spice range. Which item should I replace?',
      WRONG_CITY: 'Delivery is limited to the city in your saved profile. Would you like options there?',
      CLOSED: 'This restaurant is closed for delivery. Would you like options from an open restaurant?',
      DIFFERENT_RESTAURANT: 'Your cart already has food from one restaurant. Which restaurant do you want to use for this meal?',
      RESTAURANT_CONFLICT: 'Your cart already has food from one restaurant. Which restaurant do you want to use for this meal?',
      RESTAURANT_MISMATCH: 'Your cart already has food from one restaurant. Which restaurant do you want to use for this meal?',
      RESTAURANT_NOT_FOUND: 'I couldn’t find that restaurant. Could you confirm its name or ID?',
      ORDER_NOT_FOUND: 'I couldn’t find that order in your account. Which order ID should I check?',
      TOO_LATE: 'This order is already being prepared or has progressed beyond the cancellation window.',
      CART_CHANGED: 'The cart changed before I could apply that turn. Review the current cart before trying again.',
      PREVIEW_EXPIRED: 'That review expired. Review a fresh quote before confirming.',
      INVALID_CONFIRMATION: 'That review is no longer active. Review a fresh quote before confirming.',
      PREVIEW_SUPERSEDED: 'A newer checkout review replaced this one. Review the current cart before confirming.',
      CONFIRMATION_USED: 'That confirmation was already used. Review the current cart before confirming.',
    };
    const body = messages[code] ?? t('I couldn’t finish that step. Check the cart and try again.', 'Yeh step poora nahi hua. Cart dekh kar phir try karein.');
    const kind = body.endsWith('?') ? 'question' : 'error';
    const liveCart = result.cart ?? cart;
    return reply(kind, body, { reason: code, ...(liveCart ? { cart: liveCart } : {}) });
  }

  async function previewCart(cart: Json, lead?: string): Promise<ChatResult> {
    const snapshot = await tool('preview_order', { cart_version: cart.version });
    if (!snapshot.ok || !snapshot.preview?.confirmation_id) return issue(snapshot, cart);
    const preview = snapshot.preview;
    memory.approval = preview;
    delete memory.choices;
    delete memory.pendingIntent;
    delete memory.pendingQuantity;
    const total = money(preview.total ?? cart.total);
    const eta = preview.eta_minutes ?? cart.eta_minutes;
    const timing = Number.isFinite(eta) && eta > 0 ? t(` · about ${eta} min`, ` · lagbhag ${eta} min`) : '';
    const questionText = preview.required_approvals > 1
      ? t('Ready for the first confirmation?', 'Pehli confirmation ke liye taiyaar?')
      : t('Would you like to place this order?', 'Kya order place kar doon?');
    return reply('preview', `${lead ? `${lead}\n\n` : ''}${t('Cart total', 'Cart total')} ${total}${timing}. ${questionText}`, {
      cart: preview.cart ?? cart,
      preview: publicPreview(preview),
    });
  }

  function rememberChoices(rows: Json[], quantity: number, constraints: Constraints, acceptYes: boolean, replaceId?: string) {
    memory.choices = {
      choices: rows.map(row => ({ id: dishId(row), name: row.name, restaurantId: row.restaurant_id, quantity: row.quantity })),
      quantity,
      constraints,
      acceptYes,
      replaceId,
    };
  }

  async function noMatch(intent: Intent, constraints: Constraints, quantity: number, cart?: Json, inherent?: string, explicitAllergenThisTurn = false): Promise<ChatResult> {
    const city = profile.city ?? intent.city ?? 'your delivery city';
    const item = intent.dish ?? intent.dishId ?? intent.cuisine ?? 'a dish';
    const excluded = [...new Set([...profileAllergens(profile), ...(constraints.exclude_allergens ?? [])])];
    if (intent.restaurant || intent.restaurantId) {
      const name = intent.restaurant ?? intent.restaurantId;
      const statement = inherent
        ? `${item} conflicts with your ${inherent.replaceAll('_', ' ')} exclusion.`
        : `I couldn’t find an eligible match at ${name} in ${city}.`;
      return question(`${statement} ${t('Could you confirm the restaurant or choose a different dish?', 'Restaurant confirm kar dein ya koi aur dish batayein?')}`, { reason: inherent ? 'ALLERGEN_CONFLICT' : 'NO_MATCH', cart });
    }
    const cap = constraints.budget ?? profile.budget;
    const limit = cap == null ? '' : ` ${constraints.strict_budget ? 'below' : 'within'} ${money(cap)} total`;
    const cartNote = cart && cart.total > 0 && cap != null
      ? ` ${t(`(Your cart already has ${money(cart.total)}, leaving ${money(Math.max(0, cap - Number(Boolean(constraints.strict_budget)) - cart.total))}.)`, `(Cart mein pehle se ${money(cart.total)} hain, isliye ${money(Math.max(0, cap - Number(Boolean(constraints.strict_budget)) - cart.total))} bache hain.)`)}`
      : '';
    const timeLimit = constraints.max_eta_minutes != null ? ` within ${constraints.max_eta_minutes} minutes` : '';
    const exclusion = excluded.length ? ` with your ${excluded.join(', ').replaceAll('_', ' ')} exclusions` : '';
    const dishIdAllergenCheck = Boolean(intent.dishId && explicitAllergenThisTurn && excluded.length);
    const reason = inherent || dishIdAllergenCheck ? 'ALLERGEN_CONFLICT' : constraints.max_eta_minutes != null && !excluded.length ? 'ETA_EXCEEDED' : 'NO_MATCH';
    const safeLabel = (item.split(' ').length > 3 || item.length >= 22) && !/^D\d{4}$/i.test(item) ? 'an exact match for that' : item;
    const base = inherent
      ? `${safeLabel === 'an exact match for that' ? 'That item' : safeLabel} conflicts with your ${inherent.replaceAll('_', ' ')} exclusion.`
      : dishIdAllergenCheck
        ? `${item} cannot be added with your ${excluded.join(', ').replaceAll('_', ' ')} exclusion (or is unavailable in ${city}).`
        : `I couldn’t find ${safeLabel} in ${city}${limit}${timeLimit}${exclusion}.${cartNote}`;

    const args = searchArgs(constraints, quantity);
    applyRemainingBudget(args, profile, cart);
    const rest = cart?.restaurant?.id ?? getRows(cart)[0]?.restaurant_id;
    if (rest) args.restaurant_id = rest;
    const eligible = await tool('search_restaurants', args);
    let rows = safeChoices(flatten(eligible), quantity);
    if (intent.excludeDish) {
      const blocked = ` ${foodKey(intent.excludeDish)} `;
      rows = rows.filter(row => !` ${foodKey(row.name)} `.includes(blocked));
    }
    if (rows.length === 0 && !inherent && !dishIdAllergenCheck && usedCalls < 6) {
      // Offer an actionable alternative by relaxing ONLY negotiable constraints (never diet or allergens).
      const effectiveCap = Math.min(profile.budget ?? Infinity, constraints.budget ?? Infinity);
      const relaxed: Constraints = { ...constraints };
      let mode: 'eta' | 'budget' | '' = '';
      if (constraints.max_eta_minutes !== undefined) {
        relaxed.max_eta_minutes = constraints.max_eta_minutes + 15;
        mode = 'eta';
      } else if (constraints.budget !== undefined && (profile.budget == null || constraints.budget < profile.budget)) {
        relaxed.budget = Math.min(profile.budget ?? Infinity, constraints.budget + 100);
        relaxed.strict_budget = false;
        mode = 'budget';
      }
      if (mode) {
        const relaxedArgs = searchArgs(relaxed, quantity);
        if (intent.dishId) relaxedArgs.query = intent.dishId;
        else if (intent.dish) relaxedArgs.dish_name = intent.dish;
        if (rest) relaxedArgs.restaurant_id = rest;
        const altSearch = await tool('search_restaurants', relaxedArgs);
        const altRows = safeChoices(flatten(altSearch), quantity);
        if (altRows.length > 0) {
          const picked = altRows[0];
          if (mode === 'eta' && constraints.max_eta_minutes !== undefined) {
            const extraMin = Math.max(1, picked.eta_minutes - constraints.max_eta_minutes);
            const targetTime = picked.eta_minutes;
            // Mention the relaxed option in prose only — never populate selectable suggestions[] with a dish outside active limits.
            return question(`${base} ${t(`If you allow ${extraMin} more ${extraMin === 1 ? 'minute' : 'minutes'} (${targetTime} min), you can get ${lineText(picked, quantity)}. Would you like to relax the time limit?`, `Agar sirf ${extraMin} minute aur allow karo (${targetTime} min), toh ${lineText(picked, quantity)} mil sakta hai. Kya time limit badhayein?`)}`, {
              reason,
              cart,
            });
          }
          if (mode === 'budget' && Number.isFinite(effectiveCap)) {
            const needed = picked.price * quantity;
            const strictAdjust = constraints.strict_budget ? 1 : 0;
            const extra = Math.max(1, needed - (effectiveCap - strictAdjust));
            return question(`${base} ${t(`If you raise your budget by ${money(extra)} (to ${money(needed)}), you can get ${lineText(picked, quantity)}. Would you like to raise the budget?`, `Agar sirf ${money(extra)} budget badhao (${money(needed)} tak), toh ${lineText(picked, quantity)} mil sakta hai. Kya budget badhayein?`)}`, {
              reason,
              cart,
            });
          }
        }
      }
    }
    if (rows.length === 0) return question(`${base} ${t('Would you like to try another dish?', 'Koi aur dish chahiye?')}`, { reason, cart });
    // Suggestions always remain browse-only until the user picks an option.
    const alternatives = rows.slice(0, 1);
    rememberChoices(alternatives, quantity, constraints, true);
    return reply('suggestions', `${base} ${t('Would you like to try', 'Kya try karna hai')} ${lineText(alternatives[0], quantity)}?`, {
      suggestions: alternatives,
      reason,
      cart,
    });
  }

  const raw = typeof text === 'string' ? text.trim() : '';
  const currentApproval = memory.approval;
  delete memory.approval;
  if (!raw || raw.length > 1200) return question('What would you like to order? Send one short message.');
  const intentFromText = parseIntent(raw);
  // Context-aware additive allergy follow-up ("doodh se allergy hai" -> "peanut bhi" / "also eggs"):
  // Only runs when session already has an allergy context so ordinary dish orders ("egg biryani") are untouched.
  if (memory.pendingConflict?.type === 'ALLERGY_CONFIRM' || (memory.sessionAllergens?.length && /\b(?:bhi|also|plus|and|aur)\b/i.test(raw) && raw.split(/\s+/).length <= 5)) {
    const addon = /^(?:(?:and|aur|plus|also)\s+)?(?:peanuts?|ground[ -]?nuts?|moong[ -]?fali|palli|sing(?:dana)?|shengdana|kadale[ -]?beeja|tree[ _-]?nuts?|almonds?|cashews?|badam|kaju|nuts?|dairy|milk|doodh|lactose|eggs?|anda|ande|shellfish|prawns?|shrimps?|soy(?:a)?|gluten|wheat|maida)(?:\s+(?:bhi|too|as well))?[.!]?$/i;
    if (addon.test(raw.trim())) {
      const augmented = parseIntent(`allergic to ${raw.trim().replace(/\b(?:bhi|too|as well|also|plus|and|aur)\b/gi, '').trim()}`);
      if (augmented.constraints.exclude_allergens?.length) {
        intentFromText.constraints.exclude_allergens = [...new Set([...(intentFromText.constraints.exclude_allergens ?? []), ...augmented.constraints.exclude_allergens])];
        delete intentFromText.dish;
      }
    }
  }
  const usualRequested = /\b(?:my usual(?: order| meal)?|the usual)\b/i.test(raw);
  const explicitUsualOrder = /^(?:(?:please|can you|could you)\s+)*(?:order|reorder|add|get me)\b/i.test(raw) &&
    !/\b(?:wait|hold on|not yet|do not|don['’]t|mat karo|ruk jao)\b/i.test(raw);
  const mealPeriod = usualRequested ? undefined : requestedMealPeriod(raw);
  if (intentFromText.hinglish) memory.hinge = true;

  if (/^(?:please\s+)?(?:clear|reset) (?:my |the )?(?:remembered )?(?:meal preferences|session(?: context)?)[.!]?$/i.test(raw)) {
    delete memory.choices;
    delete memory.pendingQuantity;
    delete memory.pendingIntent;
    delete memory.pendingRestrictions;
    delete memory.sessionAllergens;
    delete memory.allergensConfirmed;
    delete memory.unresolvedRestriction;
    resetClarification(memory);
    delete memory.lastShown;
    delete memory.rejectedDishes;
    delete memory.lastAction;
    delete memory.recentTurns;
    delete memory.contextDeltas;
    delete memory.turnCounter;
    return reply('message', t('I cleared the remembered meal preferences. Saved profile and cart restrictions still apply.', 'Meal preferences reset ho gayi hain. Profile aur cart ki saved restrictions abhi bhi lagu hain.'));
  }
  if (/^(?:confirm|lock)\s+(?:all\s+)?(?:my\s+)?(?:exclusions?|allergies|restrictions?)[.!]?$/i.test(raw) ||
      (!currentApproval && memory.pendingConflict?.type === 'ALLERGY_CONFIRM' && confirmed(raw))) {
    memory.allergensConfirmed = true;
    resetClarification(memory);
    const allExcl = [...new Set([...profileAllergens(profile), ...(memory.sessionAllergens ?? [])])];
    const formatted = allExcl.length ? allExcl.map(a => `No ${a.replaceAll('_', ' ')}`).join(' · ') : 'none';
    return reply('message', t(
      `Locked exclusions for this session: ${formatted}. What would you like to eat?`,
      `Is session ke liye exclusions lock ho gayi hain: ${formatted}. Aaj kya khana hai?`,
    ));
  }
  if (declined(raw)) {
    delete memory.choices;
    delete memory.pendingQuantity;
    return reply('message', t('Checkout paused. You can edit or review your cart whenever you’re ready.', 'Checkout ruk gaya. Jab chahein cart edit ya review kar sakte hain.'));
  }
  if (approvalOverride(raw)) {
    delete memory.choices;
    return reply('message', t('Checkout requires a current cart review and a separate confirmation. What would you like to do with your cart?', 'Checkout se pehle cart review aur alag confirmation chahiye. Cart mein kya karna hai?'), { reason: 'APPROVAL_REQUIRED' });
  }

  // LLM-first intent routing (with multi-model Groq/OpenRouter fallback chain + compact SQLite disk context).
  // Only short unambiguous single-command operations bypass the LLM; conversational/pivot messages ALWAYS go through the model.
  const wordLen = raw.split(/\s+/).filter(Boolean).length;
  const hasPivotMarker = /[,;]|(?:\b(?:chhodo|छोड़|forget|leave|skip|instead|mood|swing|nahi|nahin|mat|meetha|mithai|sweet|dessert)\b)/iu.test(raw);
  const isShortCommand = ['cart', 'preview', 'track', 'cancel', 'remove', 'keep_only', 'increment', 'split', 'offers'].includes(intentFromText.action) &&
    wordLen <= 5 && !hasPivotMarker && !intentFromText.resetPreferences;
  const isPureDeterministic = confirmed(raw) || declined(raw) || approvalOverride(raw) ||
    isShortCommand ||
    Boolean(intentFromText.dishId && wordLen <= 3) ||
    Boolean(intentFromText.negatedDiet);
  let llmRouted = false;
  let llmClarify: string | undefined;
  let llmClarifyConflict: { type: 'diet' | 'allergen' | 'budget' | 'priority' | 'ambiguous' | 'restaurant'; summary: string; options?: string[] } | undefined;
  let llmAction: string | undefined;
  let llmFrustrated = false;
  let llmSuggestAlts = false;
  let llmRejected: string[] = [];
  let llmConflictDiet: 'nonveg' | 'egg' | undefined;
  if (!isPureDeterministic) {
    const activeFilters = combineMealConstraints({}, memory.pendingRestrictions ?? {}, intentFromText.constraints, memory.sessionAllergens);
    const liveCart = state.cart as Json | undefined;
    const { routed, model: routeModel } = await routeIntentWithModel(raw, {
      saved: {
        city: profile.city,
        diet: profile.diet,
        allergens: profileAllergens(profile),
        budget: profile.budget ?? null,
      },
      active: {
        ...activeFilters,
        ...(memory.rejectedDishes?.length ? { rejected: memory.rejectedDishes.slice(-4) } : {}),
      },
      deltas: (memory.contextDeltas ?? []).slice(-5),
      cart: {
        n: Array.isArray(liveCart?.items) ? liveCart.items.length : 0,
        total: liveCart && Number.isFinite(liveCart.total) ? liveCart.total : 0,
        rest: liveCart?.restaurant?.id ?? null,
      },
      lang: memory.hinge ? 'hinglish' : 'en',
    }, meta?.userKey);
    if (routeModel) model = routeModel;
    if (routed) {
      llmRouted = true;
      llmAction = routed.action;
      const ch = routed.changes ?? {};
      const cleared = routed.clear ?? [];
      pendingClear = [...cleared];
      pendingDelta = Object.fromEntries(Object.entries(ch).filter(([, v]) => v !== undefined && v !== null && (!Array.isArray(v) || v.length > 0)));
      if (routed.reply_lang === 'hinglish' || /[\u0900-\u097F]/.test(raw)) memory.hinge = true;
      if (routed.flag === 'injection') {
        pendingDeltaConflict = 'injection';
        return reply('message', t('Checkout requires a current cart review and a separate confirmation. What would you like to do with your cart?', 'Checkout se pehle cart review aur alag confirmation chahiye. Cart mein kya karna hai?'), { reason: 'APPROVAL_REQUIRED' });
      }
      if (routed.flag === 'frustration') llmFrustrated = true;
      if (routed.action === 'suggest_alternatives' || llmFrustrated) llmSuggestAlts = true;
      if (ch.reject_dishes?.length) llmRejected = ch.reject_dishes.map(foodKey).filter(Boolean);
      if ((!routed.in_domain || routed.flag === 'off_topic') && !llmFrustrated &&
          !intentFromText.dishId && !intentFromText.constraints.exclude_allergens?.length && !intentFromText.unknownRestriction) {
        pendingDeltaConflict = 'off_topic';
        return question(t(
          'I’m Genie, your food ordering assistant — I can help find dishes, check allergies or budgets, manage your cart, and track orders. What would you like to eat?',
          'Main Genie hoon, aapka food ordering assistant — dishes dhoondhne, allergy/budget check karne, cart aur order tracking mein help kar sakta hoon. Aaj kya khana hai?',
        ), { reason: 'OUT_OF_DOMAIN' });
      }
      // Apply allowed negotiable "clear" keys first (schema forbids clearing diet/allergens/budget).
      for (const key of cleared) {
        if (key === 'min_spice') {
          if (memory.pendingRestrictions) delete memory.pendingRestrictions.min_spice;
          if (ch.min_spice == null) delete intentFromText.constraints.min_spice;
        } else if (key === 'max_spice') {
          if (memory.pendingRestrictions) delete memory.pendingRestrictions.max_spice;
          if (ch.max_spice == null) delete intentFromText.constraints.max_spice;
        } else if (key === 'cuisine' && !ch.cuisine) {
          delete intentFromText.cuisine;
        } else if (key === 'sort' && !ch.sort) {
          delete intentFromText.sort;
        } else if (key === 'dish' && !ch.dish) {
          const localConflict = intentFromText.dish && dishDietConflict(intentFromText.dish, intentFromText.constraints.diet ?? profile.diet);
          if (!localConflict && !intentFromText.dishId) delete intentFromText.dish;
        } else if (key === 'max_eta_minutes' && ch.max_eta_minutes == null) {
          if (memory.pendingRestrictions && intentFromText.constraints.max_eta_minutes === undefined) {
            delete memory.pendingRestrictions.max_eta_minutes;
          }
        }
      }
      if (cleared.includes('min_spice') || cleared.includes('max_spice') || cleared.includes('cuisine')) {
        intentFromText.resetPreferences = true;
      }
      // Safety union: LLM can ONLY add allergen exclusions, unknown restrictions, or tighten diet.
      if (ch.add_allergens?.length) {
        intentFromText.constraints.exclude_allergens = [...new Set([...(intentFromText.constraints.exclude_allergens ?? []), ...ch.add_allergens])];
      }
      if (ch.unknown_restriction) intentFromText.unknownRestriction = true;
      const strictRank = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 } as const;
      const baseDiet = intentFromText.constraints.diet ?? profile.diet;
      if (ch.diet) {
        if ((baseDiet === 'veg' || baseDiet === 'jain' || baseDiet === 'eggetarian') && ch.diet === 'nonveg') {
          llmConflictDiet = 'nonveg';
        } else if ((baseDiet === 'veg' || baseDiet === 'jain') && ch.diet === 'eggetarian') {
          llmConflictDiet = 'egg';
        } else if ((!intentFromText.constraints.diet || strictRank[ch.diet] > strictRank[intentFromText.constraints.diet]) &&
            (!profile.diet || strictRank[ch.diet] >= (strictRank[profile.diet as keyof typeof strictRank] ?? 0))) {
          intentFromText.constraints.diet = ch.diet;
        }
      }
      // Narrowing filter fill-in when regex missed them (never relaxes local explicit limits).
      if (ch.budget != null && intentFromText.constraints.budget === undefined) {
        intentFromText.constraints.budget = ch.budget;
        intentFromText.constraints.strict_budget = Boolean(ch.strict_budget);
      }
      if (ch.max_eta_minutes != null && intentFromText.constraints.max_eta_minutes === undefined) {
        intentFromText.constraints.max_eta_minutes = ch.max_eta_minutes;
      }
      // Mild-spicy fix: if LLM says max_spice <= 3 ("halka sa teekha, zyada nahi"), drop greedy regex min_spice: 4.
      if (ch.max_spice != null && ch.max_spice <= 3 && intentFromText.constraints.min_spice === 4) {
        delete intentFromText.constraints.min_spice;
        intentFromText.constraints.max_spice = ch.max_spice;
        if (ch.min_spice != null && ch.min_spice <= ch.max_spice) intentFromText.constraints.min_spice = ch.min_spice;
      } else {
        if (ch.min_spice != null && intentFromText.constraints.min_spice === undefined) {
          intentFromText.constraints.min_spice = ch.min_spice;
        }
        if (ch.max_spice != null && intentFromText.constraints.max_spice === undefined) {
          intentFromText.constraints.max_spice = ch.max_spice;
        }
      }
      if (ch.sort && !intentFromText.sort) intentFromText.sort = ch.sort;
      if (ch.quantity != null && intentFromText.quantity === undefined) intentFromText.quantity = ch.quantity;
      if (ch.less_spicy && !intentFromText.lessSpicy) intentFromText.lessSpicy = true;
      if (ch.dish_id && !intentFromText.dishId) intentFromText.dishId = ch.dish_id;
      if (ch.restaurant_id && !intentFromText.restaurantId) intentFromText.restaurantId = ch.restaurant_id;
      const validCuisines = new Map([
        ['south indian', 'South Indian'], ['north indian', 'North Indian'], ['chinese', 'Chinese'],
        ['biryani', 'Biryani'], ['street food', 'Street Food'], ['healthy', 'Healthy'],
        ['desserts', 'Desserts'], ['dessert', 'Desserts'], ['sweet', 'Desserts'], ['sweets', 'Desserts'], ['seafood', 'Seafood'],
      ]);
      if (ch.cuisine) {
        const mappedCuisine = validCuisines.get(ch.cuisine.trim().toLowerCase());
        if (mappedCuisine) intentFromText.cuisine = mappedCuisine;
      }
      // LLM dish extraction wins over noisy regex leftovers (e.g. "ye log" -> null),
      // EXCEPT never let dish:null wipe a local diet-conflicting dish ("chicken" on Jain/Veg profile).
      const localDietConflict = intentFromText.dish && dishDietConflict(intentFromText.dish, intentFromText.constraints.diet ?? profile.diet);
      if (!intentFromText.dishId && !intentFromText.unknownRestriction) {
        if ((ch.dish === null && !localDietConflict) || llmSuggestAlts || (cleared.includes('min_spice') && ch.cuisine && !ch.dish)) {
          delete intentFromText.dish;
        } else if (ch.dish) {
          intentFromText.dish = ch.dish;
        }
      }
      // Let LLM rescue noisy regex action misclassifications (e.g. "hatao teekha, meetha do" -> browse),
      // without ever letting it authorize checkout/placement.
      if ((routed.action === 'browse' || llmSuggestAlts) && !intentFromText.dishId &&
          ['order', 'remove', 'cancel', 'set', 'constraints'].includes(intentFromText.action)) {
        intentFromText.action = 'browse';
      } else if (routed.action === 'order' && ['remove', 'cancel'].includes(intentFromText.action) && (ch.cuisine || ch.dish) && !intentFromText.dishId) {
        intentFromText.action = 'browse';
      }
      if (routed.conflict && routed.clarify_prompt && !llmSuggestAlts && !intentFromText.unknownRestriction &&
          !intentFromText.constraints.exclude_allergens?.length) {
        llmClarifyConflict = routed.conflict;
        llmClarify = routed.clarify_prompt;
      } else if (routed.action === 'clarify' && routed.clarify_prompt && !llmSuggestAlts && !intentFromText.dishId &&
          !intentFromText.unknownRestriction && !intentFromText.constraints.exclude_allergens?.length) {
        const looksEnglishToHindiUser = memory.hinge && /^(?:sure|what|could|would|please|tell me|which)\b/i.test(routed.clarify_prompt);
        if (!looksEnglishToHindiUser) llmClarify = routed.clarify_prompt;
      }
    }
  }

  let addedAllergensThisTurn: string[] = [];
  if (memory.pendingIntent) {
    rememberRestrictions(memory, memory.pendingIntent);
    delete memory.pendingIntent;
  }
  if (intentFromText.resetPreferences && memory.pendingRestrictions) {
    // Mood swing: clear negotiable taste/spice preferences while keeping diet, allergies, budget, and ETA strict!
    delete memory.pendingRestrictions.min_spice;
    delete memory.pendingRestrictions.max_spice;
    delete memory.lastShown;
  }
  // When switching cleanly to safe diet options right after a diet conflict ("Show me jain options under 500"),
  // don't keep a stale spice filter left over from the rejected chicken request.
  if (memory.pendingConflict?.type === 'DIET_CONFLICT' && intentFromText.constraints.diet &&
      !/\b(?:spicy|teekha|tikha|mild)\b/i.test(raw) && !intentFromText.dish) {
    if (memory.pendingRestrictions) {
      delete memory.pendingRestrictions.min_spice;
      delete memory.pendingRestrictions.max_spice;
    }
    delete intentFromText.constraints.min_spice;
    delete intentFromText.constraints.max_spice;
    resetClarification(memory);
  }
  if (!['track', 'cancel'].includes(intentFromText.action)) {
    addedAllergensThisTurn = rememberRestrictions(memory, intentFromText);
    if (addedAllergensThisTurn.length && !pendingDelta.add_allergens) {
      pendingDelta = { ...pendingDelta, add_allergens: addedAllergensThisTurn };
    }
  }
  if (intentFromText.unknownRestriction) memory.unresolvedRestriction = true;
  else if (intentFromText.constraints.exclude_allergens?.length && /^(?:i meant|i mean|mera matlab)\b/i.test(raw)) delete memory.unresolvedRestriction;

  // Semantic add-only allergy safety-net runs when LLM-first routing didn't already evaluate this turn.
  const hasSafetySignal = !llmRouted && !confirmed(raw) && !declined(raw) &&
    !intentFromText.constraints.exclude_allergens?.length && !intentFromText.unknownRestriction &&
    /\b(?:peanuts?|ground[ -]?nuts?|moong[ -]?fali|mung[ -]?fali|sheng[ -]?dana|singdana|palli(?:lu)?|verusenaga|kadale|verkadalai|nilakadalai|nuts?|almonds?|cashews?|badam|kaju|walnuts?|pistachios?|dairy|milk|doodh|lactose|ghee|butter|cream|cheese|whey|casein|eggs?|anda|ande|shellfish|prawns?|shrimps?|crabs?|lobsters?|jhinga|soy(?:a|beans?)?|gluten|wheat|maida|atta|suji|sooji|rava|gehu|celiac|coeliac|disease|condition|hives|rash|swell|itch|sick|ill|stomach|gut|tummy|vomit|puke|nause|dizzy|bloat|diarrh|cramp|migraine|asthma|react|anaphyl|throat|tongue|lips|breathe|doctor|allergic|allergy|intoleran|bad for|agree|hurt|ruin|upset|kill|hospital|clinic|epipen|hate|safe|trouble|tabiyat|bimar|bardasht|sahan|odhadhu|othadhu|padadu|padadhu|agadu|agalla|chalt[aei]|away from|stay clear|disagree)\b/i.test(raw);
  if (hasSafetySignal) {
    const safety = await checkRestrictionsWithModel(raw, meta?.userKey);
    if (safety.model) model = safety.model;
    if (safety.exclude_allergens.length) {
      intentFromText.constraints.exclude_allergens = [...new Set([...(intentFromText.constraints.exclude_allergens ?? []), ...safety.exclude_allergens])];
      addedAllergensThisTurn = [...new Set([...addedAllergensThisTurn, ...rememberRestrictions(memory, intentFromText)])];
    }
    if (safety.unknown_restriction) {
      intentFromText.unknownRestriction = true;
      memory.unresolvedRestriction = true;
    }
  }
  // Standalone or cumulative allergy declaration ("doodh se allergy hai" -> later "peanut bhi"):
  // Enforce immediately (zero unsafe cart write) and confirm ONCE per unique NEW allergen set (clarification limit).
  // Never block an already-saved profile allergen or a direct food/meal query like "jain food, gluten free".
  const savedAllergenSet = new Set(profileAllergens(profile));
  const newlyDeclaredAllergens = addedAllergensThisTurn.filter(a => !savedAllergenSet.has(a));
  const hasOrderOrBrowseVerb = /\b(?:show|list|find|browse|order|add|get|give|want|food|meal|khana|dishes?|options?|kuch|anything|something|dikhao|dikha|mangwa|bhej|khila)\b/i.test(raw);
  const isStandaloneAllergy = newlyDeclaredAllergens.length > 0 && !currentApproval && !hasOrderOrBrowseVerb &&
    !intentFromText.dish && !intentFromText.dishId && !intentFromText.cuisine && !intentFromText.restaurant &&
    !intentFromText.restaurantId && intentFromText.constraints.budget === undefined &&
    intentFromText.constraints.max_eta_minutes === undefined && intentFromText.constraints.min_spice === undefined &&
    intentFromText.constraints.max_spice === undefined && !intentFromText.unknownRestriction;
  if (isStandaloneAllergy) {
    const combinedAllergens = [...new Set([...profileAllergens(profile), ...(memory.sessionAllergens ?? [])])].sort();
    const key = `allergy:${combinedAllergens.join(',')}`;
    if (shouldClarify(memory, key, 1)) {
      const formatted = formatAllergyConfirmation(combinedAllergens, Boolean(memory.hinge));
      memory.pendingConflict = { type: 'ALLERGY_CONFIRM', key, summary: formatted.summary, allergensSnapshot: combinedAllergens };
      return question(formatted.reply, {
        reason: 'ALLERGY_CONFIRM',
        quick_actions: [
          { label: memory.hinge ? 'Haan, lock rakho' : 'Confirm for session', prompt: 'Confirm exclusions' },
          { label: memory.hinge ? 'Profile mein save karo' : 'Save to Profile', saveAllergens: combinedAllergens },
        ],
      });
    }
  }
  if (llmClarifyConflict && llmClarify && !currentApproval && !llmSuggestAlts &&
      !['diet', 'allergen'].includes(llmClarifyConflict.type)) {
    const conflictKey = `llm:${llmClarifyConflict.type}:${foodKey(llmClarifyConflict.summary).slice(0, 40)}`;
    if (shouldClarify(memory, conflictKey, 1)) {
      const mappedType = llmClarifyConflict.type === 'priority' ? 'PRIORITY_CONFLICT'
        : llmClarifyConflict.type === 'budget' ? 'BUDGET_CONFLICT'
          : llmClarifyConflict.type === 'restaurant' ? 'RESTAURANT_CONFLICT'
            : 'AMBIGUOUS_CONFLICT';
      memory.pendingConflict = { type: mappedType, key: conflictKey, summary: llmClarifyConflict.summary };
      pendingDeltaConflict = llmClarifyConflict.type;
      const quickActions = llmClarifyConflict.options?.slice(0, 2).map(label => ({ label, prompt: label }));
      return question(llmClarify, {
        reason: mappedType,
        ...(quickActions?.length ? { quick_actions: quickActions } : {}),
      });
    }
    // Clarification cap reached: never auto-add on an unresolved conflict — browse safe options instead!
    if (!intentFromText.dishId && ['order', 'constraints'].includes(intentFromText.action)) {
      intentFromText.action = 'browse';
    }
  }
  if (llmClarify && !llmClarifyConflict && llmAction === 'clarify' && !llmSuggestAlts && !currentApproval &&
      !memory.lastShown?.length && !intentFromText.constraints.budget && !intentFromText.constraints.min_spice &&
      shouldClarify(memory, `clarify:${foodKey(raw).slice(0, 32)}`, 1)) {
    return question(llmClarify, { reason: 'CLARIFY' });
  }

  // Handle negated diet statements ("I am NOT vegetarian, order chicken tikka") without flipping them to veg!
  if (intentFromText.negatedDiet && profile.diet === intentFromText.negatedDiet) {
    const label = profile.diet === 'jain' ? 'Jain' : profile.diet === 'eggetarian' ? 'Eggetarian' : 'Vegetarian';
    return question(t(
      `Your saved profile is set to ${label}, so I kept that filter active. Please update your diet in Profile if you’d like to switch away from ${label}.`,
      `Aapka saved profile ${label} set hai, isliye maine wahi filter rakha. Diet badalne ke liye Profile mein update kar dein.`,
    ), { reason: 'DIET_CONFLICT' });
  }

  // Reject conditional/clock-deadline approvals cleanly — never place without verifiable ETA!
  if (intentFromText.unsupportedDeadline) {
    return question(t('I can’t verify a clock deadline directly. How many minutes from now should delivery take?', 'Clock deadline seedhe verify nahi ho sakti. Abhi se kitne minute mein delivery chahiye?'), { reason: 'ETA_EXCEEDED' });
  }

  // Handle "I'm vegetarian, but my friend eats chicken" — keep veg safe and clarify!
  if (intentFromText.friendDietConflict) {
    return question(t('I kept your vegetarian preference active. Should I show vegetarian options only, or would you like to start a Group order so each person has their own diet?', 'Maine vegetarian preference rakhi hai. Sirf veg options dikhaun, ya alag diets ke liye Group order start karein?'), { reason: 'DIET_CONFLICT' });
  }

  // Only this path may invoke placement. Parsed intents, tool data and model output never reach it.
  if (currentApproval && !memory.unresolvedRestriction && confirmed(raw)) {
    const result = await tool('place_order', { confirmation_id: currentApproval.confirmation_id });
    if (result.ok && result.code === 'SECOND_CONFIRMATION_REQUIRED' && result.preview?.confirmation_id) {
      memory.approval = result.preview;
      const total = money(result.preview.total ?? currentApproval.total);
      return reply('approval_required', t(`This order totals ${total}. Confirm again to place it?`, `Order total ${total} hai. Place karne ke liye dobara confirm karein?`), {
        preview: publicPreview(result.preview), cart: result.preview.cart ?? currentApproval.cart,
      });
    }
    if (result.ok && result.order) {
      const order = result.order;
      memory.lastOrder = order.id ?? order.order_id;
      memory.lastRestaurantId = order.restaurant?.id ?? memory.lastRestaurantId;
      delete memory.focus;
      // Clear single-meal caps/spice/ETA after checkout, BUT keep declared session allergies!
      const savedAllergens = memory.sessionAllergens;
      if (savedAllergens?.length) memory.pendingRestrictions = { exclude_allergens: [...savedAllergens] };
      else delete memory.pendingRestrictions;
      delete memory.unresolvedRestriction;
      return reply('order', t(`Order placed for ${money(order.total)}. You can ask me to track it.`, `${money(order.total)} ka order place ho gaya. Tracking ke liye pooch sakte hain.`), { order });
    }
    const live = await tool('view_cart');
    return issue(result, live.cart);
  }

  let intent = intentFromText;
  const chosen = selectedChoice(raw, memory.choices, intent.choiceIndex);
  if (chosen && memory.choices) {
    const source = memory.choices.replaceId;
    if (intent.choiceIndex && intent.lessSpicy) {
      intent = {
        ...intent,
        action: 'browse',
        constraints: constraintsFor(memory.choices.constraints, { max_spice: 2 }),
        restaurantId: chosen.restaurantId,
        dish: undefined,
        dishId: undefined,
      };
    } else {
      intent = {
        action: source ? 'swap' : 'order',
        constraints: constraintsFor(memory.choices.constraints, intent.constraints),
        quantity: chosen.quantity ?? intent.quantity ?? memory.choices.quantity,
        source,
        dish: foodKey(chosen.name),
        dishId: chosen.id,
        restaurantId: chosen.restaurantId,
        hinglish: intent.hinglish,
      };
    }
  } else if (confirmed(raw)) {
    if (memory.unresolvedRestriction) return question(t('Which listed allergen did you mean?', 'Kaunsa listed allergen tha?'), { reason: 'UNKNOWN_RESTRICTION' });
    const live = await tool('view_cart');
    if (getRows(live.cart).length === 0) return question(t('What would you like to add to your cart?', 'Cart mein kya add karna hai?'));
    return reply('message', t('Say “review my cart” to get a fresh quote before checkout.', 'Checkout se pehle fresh quote ke liye “review my cart” likhein.'), { cart: live.cart });
  }
  delete memory.choices;

  if (mealPeriod && ['order', 'browse', 'constraints'].includes(intent.action)) {
    const genericWords = new Set(['recommendations', 'recommendation', 'ideas', 'right', 'should', 'can', 'could', 'i', 'eat', 'get', 'have', 'for', 'would', 'like', 'to', 'of', 'warming', 'refreshing', 'hot', 'cold']);
    const genericDish = intent.dish?.split(' ').every(word => genericWords.has(word));
    intent = { ...intent, action: 'browse', ...(genericDish ? { dish: undefined } : {}) };
  }

  if (memory.unresolvedRestriction && !['track', 'cancel', 'cart', 'remove', 'split'].includes(intent.action)) {
    return question(t('I couldn’t verify that restriction. Which listed allergen did you mean? You can also say “reset meal preferences” to clear the request.', 'Yeh restriction verify nahi ho payi. Kaunsa listed allergen tha? Request clear karne ke liye “reset meal preferences” likh sakte hain.'), { reason: 'UNKNOWN_RESTRICTION' });
  }
  if (intent.ambiguous) {
    return question(t('Tell me the one dish or cart change you’d like me to handle first?', 'Pehle kaunsi ek dish ya cart change karna hai?'));
  }
  if (!validNumber(intent.quantity, 1, 50)) return question('Choose a whole-number quantity between 1 and 50. How many portions would you like?');
  if (!validNumber(intent.constraints.budget, 1, 100000) || !validNumber(intent.constraints.max_eta_minutes, 1, 1440)) {
    return question('What whole-rupee budget and delivery time in minutes should I use?');
  }
  if (intent.city && profile.city && intent.city !== profile.city) {
    return question(t(`Your delivery profile is set to ${profile.city}. Would you like options there?`, `Delivery profile ${profile.city} par set hai. Wahan ke options dekhein?`), { reason: 'WRONG_CITY' });
  }

  if (intent.action === 'track' || intent.action === 'cancel') {
    const id = intent.orderId ?? memory.lastOrder;
    if (!id) return question(t('Which order ID should I look up?', 'Kaunsa order ID check karun?'));
    const result = await tool(intent.action === 'track' ? 'track_order' : 'cancel_order', { order_id: id });
    if (!result.ok || !result.order) return issue(result);
    const position = String(result.order.status ?? 'updated').toLowerCase().replaceAll('_', ' ');
    return reply('order', t(`Your order is ${position}.`, `Order status ${position} hai.`), { order: result.order });
  }

  if (!llmSuggestAlts && !usualRequested && !mealPeriod && !intent.dish && !intent.dishId && !intent.cuisine && !intent.restaurant && !intent.restaurantId && !intent.repeatRestaurant && !intent.light &&
      !intent.sort && !Object.keys(intent.constraints).length && ['order', 'browse'].includes(intent.action)) {
    if (intent.quantity) memory.pendingQuantity = intent.quantity;
    const extracted = await extractIntent(raw, intent, meta?.userKey);
    intent = extracted.intent;
    model = extracted.model;
    if (intent.constraints.exclude_allergens?.length || intent.constraints.diet || intent.constraints.budget !== undefined) {
      rememberRestrictions(memory, intent);
    }
    if (!intent.dish) return question(t('What dish or cuisine are you in the mood for?', 'Kaunsi dish ya cuisine khani hai?'));
  }

  const live = await tool('view_cart', usualRequested || intent.repeatRestaurant ? { include_usual: true } : {});
  if (!live.ok || !live.cart) return issue(live);
  const cart: Json = live.cart;
  const usual: Json | undefined = live.usual;
  const rows = getRows(cart);
  if (rows.length === 0 && cart) delete memory.focus;
  const stored = constraintsFor(cart?.constraints);
  const remembered = combineMealConstraints(chosen ? intent.constraints : {}, memory.pendingRestrictions ?? {}, {}, memory.sessionAllergens);
  const constraints = combineMealConstraints(stored, remembered, intentFromText.constraints, memory.sessionAllergens);
  const apply = async (target: Json, quantity: number, mode: string, replaceDishId?: string) => tool('add_to_cart', {
    dish_id: dishId(target), quantity, ...(mode !== 'add' ? { mode } : {}),
    ...(replaceDishId ? { replace_dish_id: replaceDishId } : {}),
    ...(cart ? { cart_version: cart.version } : {}), constraints,
  });

  if (intent.action === 'offers') {
    return reply('message', t(
      'There are no offers, coupons, or discounts in this demo platform or the official Twiggy catalogue. All prices shown are exact dataset INR values with no extra fees.',
      'Is demo platform aur official Twiggy dataset mein abhi koi offers, coupons ya discounts available nahi hain. Sabhi prices exact dataset INR values hain (koi extra fee nahi).',
    ));
  }

  if (intent.action === 'split') {
    const people = intent.splitCount;
    if (!validNumber(people, 2, 50) || !people) {
      return question(t('How many people should I split this cart between?', 'Kitne logon mein split karna hai?'));
    }
    if (!rows.length) {
      return question(t('Your cart is empty. Add items first or open Group order to invite friends?', 'Cart khali hai. Pehle dish add karein ya Group order kholein?'), { cart });
    }
    const perPerson = Math.ceil(cart!.total / people);
    const remainder = cart!.total % people;
    const note = remainder ? ` (approx. ${money(perPerson)} each; total ${money(cart!.total)})` : ` (${money(perPerson)} each)`;
    return reply('message', t(`Splitting ${money(cart!.total)} across ${people} people comes to ${money(perPerson)} per person${remainder ? ' rounded up' : ''}${note}. Open Group order to let each person add dishes under their own dietary limits.`, `${money(cart!.total)} ko ${people} logon mein baatne par ${money(perPerson)} per person hoga. Alag diets ke liye Group order use karein.`), { cart });
  }

  if (intent.action === 'keep_only' && cart) {
    if (!rows.length) return reply('message', t('Your cart is empty.', 'Cart abhi khali hai.'), { cart });
    const kept = resolveLine(rows, intent.source, memory.focus);
    if (!kept) {
      return question(t(`Which item should I keep? ${rows.map(row => `${row.name} (${row.quantity})`).join(', ')}.`, `Kaunsi item rakhni hai? ${rows.map(row => `${row.name} (${row.quantity})`).join(', ')}.`), { cart });
    }
    const toRemove = rows.filter(row => dishId(row) !== dishId(kept));
    if (!toRemove.length) return previewCart(cart, t(`Only ${kept.name} is in your cart.`, `Cart mein sirf ${kept.name} hi hai.`));
    let current = cart;
    for (const row of toRemove) {
      const removed = await tool('add_to_cart', { dish_id: dishId(row), mode: 'remove', cart_version: current.version, constraints });
      if (!removed.ok) return issue(removed, current);
      current = removed.cart;
    }
    memory.focus = dishId(kept);
    return previewCart(current, t(`Kept ${kept.name} and removed the rest.`, `${kept.name} rakh liya aur baaki hata diya.`));
  }

  if (intent.action === 'increment' && cart) {
    const line = resolveLine(rows, intent.source, memory.focus);
    if (!line) {
      return question(t('Which dish should I add one more of?', 'Kaunsi dish ek aur add karni hai?'), { cart });
    }
    const nextQuantity = line.quantity + 1;
    const updated = await apply(line, nextQuantity, 'set');
    if (!updated.ok) {
      if (failureCode(updated) === 'BUDGET_EXCEEDED' && updated.alternative) {
        const alternatives = safeChoices([updated.alternative], nextQuantity);
        rememberChoices(alternatives, nextQuantity, constraints, true, dishId(line));
        const details = updated.error?.details ?? updated.details ?? updated;
        const shortfall = Number.isFinite(details.shortfall) ? ` by ${money(details.shortfall)}` : '';
        return reply('suggestions', `${t(`Adding one more exceeds your budget${shortfall}. Would you like to swap to`, `Ek aur add karne par budget cross ho jayega. Kya swap karein`)} ${lineText(alternatives[0], nextQuantity)}?`, {
          reason: 'BUDGET_EXCEEDED', suggestions: alternatives, cart: updated.cart ?? cart,
        });
      }
      return issue(updated, cart);
    }
    memory.focus = dishId(line);
    return previewCart(updated.cart);
  }

  if (usualRequested && cart) {
    const usualLines = getRows(usual);
    if (!usualLines.length) return question(t('I couldn’t find an eligible usual from your delivered orders. What would you like to try today?', 'Delivered orders mein eligible usual nahi mila. Aaj kya try karein?'), { cart, reason: 'NO_USUAL' });
    const choices = usualLines.flatMap(line => {
      if (intent.restaurantId && line.restaurant_id !== intent.restaurantId) return [];
      if (intent.restaurant && foodKey(line.restaurant_name) !== foodKey(intent.restaurant)) return [];
      if (intent.cuisine && foodKey(line.category) !== foodKey(intent.cuisine)) return [];
      const quantity = usualLines.length === 1 ? intent.quantity ?? line.quantity : line.quantity;
      return eligibleUsualLine(line, quantity, constraints, profile, cart!) ? [{ ...line, quantity, total: line.price * quantity }] : [];
    });
    if (!choices.length) return question(t('Your usual doesn’t fit this cart or your current preferences. What else would you like to try?', 'Usual current cart ya preferences se match nahi karta. Koi aur dish try karein?'), { cart, reason: 'NO_MATCH' });
    if (explicitUsualOrder && usualLines.length === 1 && !rows.length) {
      const line = choices[0];
      const updated = await apply(line, line.quantity, 'add');
      if (!updated.ok) return issue(updated, cart);
      memory.focus = dishId(line);
      const facts = eligibilityText(line, profile, constraints);
      return previewCart(updated.cart, `${t('From your delivered orders', 'Aapke delivered orders se')}\n${lineText(line, line.quantity)}${facts ? `\n${facts}` : ''}`);
    }
    rememberChoices(choices, 1, constraints, false);
    return reply('suggestions', `${t('From your delivered orders', 'Aapke delivered orders se')}\n${choices.map((line, index) => `${index + 1}. ${lineText(line, line.quantity)}`).join('\n')}\n\n${t('Which dish would you like to add?', 'Kaunsi dish add karein?')}`, { cart, suggestions: choices });
  }

  if (intent.action === 'cart') {
    if (!rows.length) return reply('message', t('Your cart is empty.', 'Cart abhi khali hai.'), { cart });
    const tail = intent.doNotOrder ? t(' Order not placed.', ' Order abhi place nahi kiya hai.') : '';
    return reply('message', `${rows.map(row => lineText(row, row.quantity)).join('\n')}\n\n${t('Cart total', 'Cart total')} ${money(cart!.total)}.${tail}`, { cart });
  }

  // Handle dish rejection & "aur suggest karo" using compact disk memory (activeFilters + rejectedDishes)
  // without ever losing Turn 1's allergy/diet/budget/spice filters or asking "what vibe?".
  if (llmSuggestAlts && !memory.unresolvedRestriction) {
    const newRejects = llmRejected.length
      ? llmRejected
      : llmFrustrated
        ? []
        : (memory.lastShown ?? []).map(item => foodKey(item.name)).filter(Boolean);
    memory.rejectedDishes = [...new Set([...(memory.rejectedDishes ?? []), ...newRejects])].slice(-8);
    const altConstraints = combineMealConstraints({}, memory.pendingRestrictions ?? {}, intentFromText.constraints, memory.sessionAllergens);
    const altArgs = searchArgs(altConstraints, 1);
    altArgs.limit = 25;
    const altFound = await tool('search_restaurants', altArgs);
    if (!altFound.ok) return issue(altFound, cart);
    const rejectedList = memory.rejectedDishes ?? [];
    const candidates = flatten(altFound).filter(row => {
      const name = foodKey(String(row.name ?? ''));
      return !rejectedList.some(rej => rej && (name === rej || name.includes(rej) || rej.includes(name)));
    });
    const uniqueAlts = safeChoices(candidates, 1);
    const lead = llmFrustrated
      ? t('Sorry about that — here are concrete options using your saved filters:', 'Maaf kijiye — aapke filters ke hisaab se yeh options hain:')
      : t('Got it, skipping the earlier pick and keeping your filters. Here are other options:', 'Theek hai, pichli dish chhod kar aapke filters ke saath yeh options hain:');
    if (!uniqueAlts.length) {
      return question(`${lead} ${t('Nothing else matched all your current filters. Should I relax spice or budget (keeping diet and allergies strict)?', 'Current filters mein aur dishes nahi mili. Kya spice ya budget thoda adjust karein (diet aur allergy strict rahenge)?')}`, { reason: 'NO_MATCH', cart });
    }
    rememberChoices(uniqueAlts, 1, altConstraints, false);
    const cartNote = rows.length ? t('\n(Picking a different restaurant will ask before replacing your current draft.)', '\n(Agar dusre restaurant ki dish chuni, to pehle cart swap poochunga.)') : '';
    return reply('suggestions', `${lead}\n${uniqueAlts.map((row, index) => `${index + 1}. ${lineText(row, 1)}`).join('\n')}${cartNote}\n\n${t('Which one would you like?', 'Kaunsi try karni hai?')}`, { suggestions: uniqueAlts, cart });
  }
  if (intent.action === 'preview' && cart) {
    if (!rows.length) return issue({ code: 'EMPTY_CART' }, cart);
    if (hasNewRestrictions(stored, constraints)) {
      const revised = await apply(rows[0], rows[0].quantity, 'set');
      if (!revised.ok) return issue(revised, cart);
      return previewCart(revised.cart);
    }
    return previewCart(cart);
  }

  if (['set', 'remove', 'swap', 'constraints'].includes(intent.action)) {
    const target = intent.source ?? (intent.action !== 'swap' ? intent.dishId ?? intent.dish : undefined);
    const line = resolveLine(rows, target, memory.focus);
    if (!line) {
      if (intent.action === 'set' && intent.quantity && !rows.length) memory.pendingQuantity = intent.quantity;
      if (intent.action === 'constraints' && !rows.length) {
        return question(t('What dish or cuisine should I look for with those preferences?', 'In preferences ke saath kaunsi dish ya cuisine dekhein?'));
      }
      const choices = rows.length ? ` ${rows.map(row => `${row.name} (${row.quantity})`).join(', ')}.` : '';
      const ask = intent.action === 'set' && intent.quantity
        ? t(`Which dish would you like ${intent.quantity} of?`, `Kaunsi dish ki ${intent.quantity} portions chahiye?`)
        : t('Which item should I change?', 'Kaunsi item badalni hai?');
      return question(`${ask}${choices}`, { cart });
    }
    if (intent.action === 'set' && intent.quantity === undefined) return question(t('How many portions should I set?', 'Kitni portions rakhni hain?'), { cart });
    if (intent.action === 'swap') {
      if (!intent.lessSpicy && !intent.dish && !intent.dishId && !intent.constraints.diet) {
        return question(t(`What should I swap in for ${line.name}?`, `${line.name} ki jagah kaunsi dish chahiye?`), { cart });
      }
      if (intent.constraints.diet) constraints.diet = intent.constraints.diet;
      if (intent.lessSpicy) {
        if (!Number.isFinite(line.spice_level) || line.spice_level <= 0) return question(`I couldn’t find a lower recorded spice level than ${line.name}. What other change would you like?`, { cart });
        constraints.min_spice = 0;
        constraints.max_spice = line.spice_level - 1;
      }
      const swapQuantity = intent.quantity ?? line.quantity;
      const params = searchArgs(constraints, swapQuantity);
      applyRemainingBudget(params, profile, cart, line.price * line.quantity);
      params.restaurant_id = line.restaurant_id ?? cart?.restaurant?.id;
      if (intent.dishId) params.query = intent.dishId;
      else if (intent.dish) params.dish_name = intent.dish;
      const available = await tool('search_restaurants', params);
      if (!available.ok) return issue(available, cart);
      const options = flatten(available).filter(option => dishId(option) !== dishId(line) &&
        (!intent.dishId || dishId(option) === intent.dishId) && (!intent.lessSpicy || option.spice_level < line.spice_level));
      const replacement = options[0];
      if (!replacement) return question(t('I couldn’t find an eligible swap at this restaurant. Which change would you like instead?', 'Is restaurant mein matching swap nahi mila. Koi aur cart change karein?'), { cart, reason: 'NO_MATCH' });
      const updated = await apply(replacement, swapQuantity, 'replace', dishId(line));
      if (!updated.ok) return issue(updated, cart);
      memory.focus = dishId(replacement);
      if (intent.lessSpicy) memory.pendingRestrictions = constraintsFor(memory.pendingRestrictions, {
        min_spice: constraints.min_spice, max_spice: constraints.max_spice,
      });
      return previewCart(updated.cart, `${line.name} → ${lineText(replacement, swapQuantity)}.`);
    }
    const quantity = intent.quantity ?? line.quantity;
    const updated = await apply(line, quantity, intent.action === 'remove' ? 'remove' : 'set');
    if (!updated.ok) {
      if (intent.action === 'set' && failureCode(updated) === 'BUDGET_EXCEEDED' && updated.alternative) {
        const alternatives = safeChoices([updated.alternative], quantity);
        rememberChoices(alternatives, quantity, constraints, true, dishId(line));
        const details = updated.error?.details ?? updated.details ?? updated;
        const shortfall = Number.isFinite(details.shortfall) ? ` by ${money(details.shortfall)}` : '';
        return reply('suggestions', `${t(`That quantity exceeds your budget${shortfall}. Would you like to swap to`, 'Yeh quantity budget se bahar hai. Kya is dish par swap karein')} ${lineText(alternatives[0], quantity)}?`, {
          reason: 'BUDGET_EXCEEDED', suggestions: alternatives, cart: updated.cart ?? cart,
        });
      }
      return issue(updated, cart);
    }
    if (intent.action === 'remove') delete memory.focus;
    else memory.focus = dishId(line);
    if (!getRows(updated.cart).length) return reply('message', t('Removed the item. Your cart is empty.', 'Item hata di. Cart khali hai.'), { cart: updated.cart });
    if (memory.unresolvedRestriction) return reply('message', t('Removed the item. Clarify the pending restriction before checkout.', 'Item hata di. Checkout se pehle pending restriction clear karein.'), { cart: updated.cart, reason: 'UNKNOWN_RESTRICTION' });
    const lead = intent.action === 'remove' ? `${t('Removed', 'Hata diya')} ${line.name}.` : undefined;
    return previewCart(updated.cart, lead);
  }

  // Resolve "same restaurant as last time"
  if (intent.repeatRestaurant && !intent.restaurantId) {
    const previousRest = usual?.restaurant?.id ?? memory.lastRestaurantId;
    if (!previousRest) {
      return question(t('I couldn’t find a previous restaurant in your orders. Which restaurant would you like to browse?', 'Pichhla restaurant nahi mila. Kaunsa restaurant dekhna hai?'), { cart, reason: 'NO_USUAL' });
    }
    intent = { ...intent, restaurantId: previousRest, action: intent.dish || intent.dishId ? intent.action : 'browse' };
  }

  const quantity = intent.quantity ?? memory.pendingQuantity ?? 1;
  delete memory.pendingQuantity;
  const excluded = [...new Set([...profileAllergens(profile), ...(constraints.exclude_allergens ?? [])])];
  const forbidden = intent.dish && inherentAllergen(intent.dish, excluded);
  if (forbidden) return noMatch(intent, constraints, quantity, cart, forbidden);

  // Explicitly call out veg/jain/eggetarian vs non-veg/egg contradictions (including typos like "chicken ikka" or LLM returning dish:null + diet:"nonveg").
  const activeDiet = constraints.diet ?? profile.diet;
  const rawDietConflict = intent.dish ? dishDietConflict(intent.dish, activeDiet) : undefined;
  const dietConflict = rawDietConflict ?? (activeDiet && activeDiet !== 'nonveg' ? llmConflictDiet : undefined);
  const conflictTermMatch = /\b(chicken|chiken|chickn|chkn|murga|murgh|mutton|lamb|goat|beef|pork|fish|machh?li|prawns?|shrimps?|crabs?|lobsters?|jhinga|keema|kheema|meat|non[ -]?veg|pepperoni|sausage|bacon|ham|eggs?|omelette|omlette|anda|ande|bhurji)\b/i.exec(raw);
  const conflictDishLabel = (intent.dish && !/^(?:kaam|karo|bhai|yaar)\b/i.test(intent.dish) ? intent.dish : undefined)
    ?? conflictTermMatch?.[1]?.toLowerCase()
    ?? intent.dish
    ?? (dietConflict === 'egg' ? 'egg dish' : 'non-veg dish');
  if (dietConflict) {
    const label = activeDiet === 'jain' ? 'Jain' : activeDiet === 'eggetarian' ? 'Eggetarian' : 'Vegetarian';
    const itemType = dietConflict === 'egg' ? 'contains egg' : 'non-veg';
    const sameMessageConflict = Boolean(intentFromText.constraints.diet && intentFromText.constraints.diet !== 'nonveg');
    // Don't carry a conflicting non-veg turn's spice requirement into safe Jain/Veg follow-up searches.
    if (memory.pendingRestrictions) {
      delete memory.pendingRestrictions.min_spice;
      delete memory.pendingRestrictions.max_spice;
    }
    const safeArgs = searchArgs({ ...constraints, diet: activeDiet }, quantity);
    applyRemainingBudget(safeArgs, profile, cart);
    if (cart?.restaurant?.id) safeArgs.restaurant_id = cart.restaurant.id;
    let altRes = await tool('search_restaurants', safeArgs);
    let alts = safeChoices(flatten(altRes), quantity);
    if (!alts.length && (safeArgs.min_spice !== undefined || safeArgs.max_spice !== undefined) && usedCalls < 6) {
      const { min_spice: _minS, max_spice: _maxS, ...relaxedSpiceArgs } = safeArgs;
      altRes = await tool('search_restaurants', relaxedSpiceArgs);
      alts = safeChoices(flatten(altRes), quantity);
    }
    const topAlt = alts[0] ?? null;
    if (alts.length) rememberChoices(alts.slice(0, 1), quantity, { ...constraints, diet: activeDiet, min_spice: undefined, max_spice: undefined }, true);
    const budgetCap = constraints.budget ?? profile.budget;
    const budgetNote = budgetCap != null ? ` · Budget: ≤ ${money(budgetCap)}` : '';
    const conflictKey = `diet:${activeDiet}:${dietConflict}`;
    const askOnce = shouldClarify(memory, conflictKey, 1);
    if (askOnce) {
      memory.pendingConflict = {
        type: 'DIET_CONFLICT',
        key: conflictKey,
        summary: `${label} vs ${conflictDishLabel} (${itemType})`,
      };
      const formatted = formatDietConflict(
        label,
        conflictDishLabel,
        itemType,
        budgetNote,
        topAlt ? lineText(topAlt, quantity) : null,
        Boolean(memory.hinge),
        sameMessageConflict,
      );
      const switchTo = dietConflict === 'egg' ? 'eggetarian' : 'nonveg';
      return reply(topAlt ? 'suggestions' : 'question', formatted, {
        reason: 'DIET_CONFLICT',
        ...(topAlt ? { suggestions: [topAlt] } : {}),
        quick_actions: [
          {
            label: memory.hinge ? `${label} options dikhao` : `Show ${label} options`,
            prompt: memory.hinge
              ? `${label} options dikhao${budgetCap != null ? ` ${budgetCap} tak` : ''}`
              : `Show me ${activeDiet === 'veg' ? 'vegetarian' : activeDiet} options${budgetCap != null ? ` under ${budgetCap}` : ''}`,
          },
          {
            label: memory.hinge ? `Haan, tab bhi ${conflictDishLabel} chahiye` : `Yes, still show ${conflictDishLabel}`,
            switchDiet: switchTo,
            prompt: memory.hinge
              ? `${conflictDishLabel}${budgetCap != null ? ` ${budgetCap} ke andar dikhao` : ' dikhao'}`
              : `${conflictDishLabel}${budgetCap != null ? ` under ${budgetCap}` : ''}`,
          },
        ],
        cart,
      });
    }
    // Clarification limit reached: don't repeat the same lecture — show safe alternatives directly!
    resetClarification(memory);
    const safeList = alts.slice(0, 3);
    if (safeList.length) rememberChoices(safeList, quantity, { ...constraints, diet: activeDiet }, false);
    const directMsg = safeList.length
      ? `${t(`Keeping your ${label} filter active. Here are eligible options:`, `Aapka ${label} filter active rakha hai. Yeh safe options hain:`)}\n${safeList.map((r, i) => `${i + 1}. ${lineText(r, quantity)}`).join('\n')}`
      : t(`Keeping your ${label} filter active — no matching dishes found within your budget.`, `Aapka ${label} filter active hai — is budget mein matching dish nahi mili.`);
    return reply(safeList.length ? 'suggestions' : 'question', directMsg, {
      reason: 'DIET_CONFLICT',
      ...(safeList.length ? { suggestions: safeList } : {}),
      cart,
    });
  }

  const params = searchArgs(constraints, quantity);
  if (mealPeriod && !intent.sort) params.limit = 100;
  applyRemainingBudget(params, profile, cart);
  if (intent.dishId) params.query = intent.dishId;
  else if (intent.dish) params.dish_name = intent.dish;
  if (intent.restaurant) params.restaurant_name = intent.restaurant;
  if (intent.restaurantId) params.restaurant_id = intent.restaurantId;
  if (intent.cuisine) params.cuisine = intent.cuisine;
  if (intent.sort) params.sort = intent.sort;
  if (cart?.restaurant?.id && !params.restaurant_id && !params.restaurant_name) params.restaurant_id = cart.restaurant.id;
  const browseMenu = intent.action === 'browse' && Boolean(intent.restaurantId) && !intent.dish && !intent.dishId;
  const found = await tool(browseMenu ? 'get_menu' : 'search_restaurants', params);
  if (!found.ok) return issue(found, cart);
  let options = browseMenu && found.restaurant ? flatten({ restaurants: [{ ...found.restaurant, dishes: found.dishes }] }) : flatten(found);
  if (intent.dishId) options = options.filter(row => dishId(row) === intent.dishId);
  if (intent.dish && !intent.dishId) {
    const phrase = ` ${foodKey(intent.dish)} `;
    options = options.filter(row => ` ${foodKey(row.name)} `.includes(phrase));
  }
  if (intent.excludeDish) {
    const blocked = ` ${foodKey(intent.excludeDish)} `;
    options = options.filter(row => !` ${foodKey(row.name)} `.includes(blocked));
  }
  if (intent.restaurant) options = options.filter(row => foodKey(row.restaurant_name) === foodKey(intent.restaurant!));
  if (intent.light && !intent.dish && !intent.sort) {
    const light = /\b(?:salad|sprouts|idli|upma|millet|khichdi)\b/i;
    options = options.sort((a, b) => Number(light.test(b.name)) - Number(light.test(a.name)));
  }
  if (mealPeriod && !intent.sort) {
    const mealFit = mealDishes[mealPeriod];
    options.sort((a, b) => Number(mealFit.test(b.name)) - Number(mealFit.test(a.name)));
  }
  // Retry conversational/vague search misses with Groq. Keep all commerce filters
  // and never convert a model interpretation into consent to change the cart.
  if (!options.length && intent.dish && !intent.dishId && !intent.restaurant && !intent.restaurantId &&
      !intentFromText.constraints.exclude_allergens?.length && !intentFromText.unknownRestriction &&
      model.provider === 'local' && ['order', 'browse'].includes(intent.action)) {
    const extracted = await extractIntent(raw, intent, meta?.userKey);
    model = extracted.model;
    const term = extracted.intent.dish;
    const narrowed = constraintsFor(constraints, extracted.intent.constraints);
    const retryParams = { ...params, ...searchArgs(narrowed, quantity) };
    applyRemainingBudget(retryParams, profile, cart);
    if (cart?.restaurant?.id && !retryParams.restaurant_id && !retryParams.restaurant_name) retryParams.restaurant_id = cart.restaurant.id;
    if (extracted.intent.action === 'browse' && term && term !== intent.dish && !inherentAllergen(term, excluded)) {
      const retry = await tool('search_restaurants', { ...retryParams, dish_name: term });
      if (retry.ok) {
        options = flatten(retry).filter(row => ` ${foodKey(row.name)} `.includes(` ${term} `));
        if (options.length) intent = { ...extracted.intent, action: 'browse', constraints: narrowed };
      }
    } else if (extracted.intent.action === 'browse' && !term && usedCalls < 6) {
      // Groq recognized the unmatched phrase as mood/filler, not a literal dish — retry with filters only.
      const { dish_name: _ignored, ...filterOnly } = retryParams;
      const retry = await tool('search_restaurants', filterOnly);
      if (retry.ok) {
        options = flatten(retry);
        if (options.length) intent = { ...extracted.intent, dish: undefined, action: 'browse', constraints: narrowed };
      }
    }
  }
  if (!options.length) {
    // Use grounded server conflict_hint for exact dish IDs (e.g. "Order D0002" on veg, or D2114 over saved profile budget).
    const hint = typeof found.conflict_hint === 'string' ? found.conflict_hint : '';
    if (hint && intent.dishId) {
      if (hint.startsWith('DIET_CONFLICT:')) {
        const itemType = hint.split(':')[1] === 'egg' ? 'contains egg' : 'non-veg';
        const label = (constraints.diet ?? profile.diet) === 'jain' ? 'Jain' : (constraints.diet ?? profile.diet) === 'eggetarian' ? 'Eggetarian' : 'Vegetarian';
        return question(t(
          `${intent.dishId} is ${itemType}, which conflicts with your ${label} profile. Would you like a ${label} dish instead?`,
          `${intent.dishId} ${itemType} hai aur aapka profile ${label} hai. Kya koi ${label} option try karein?`,
        ), { reason: 'DIET_CONFLICT', cart });
      }
      if (hint.startsWith('ALLERGEN_CONFLICT:')) {
        const allergen = hint.split(':')[1].replaceAll('_', ' ') || 'an excluded allergen';
        return question(t(
          `${intent.dishId} lists ${allergen}, which conflicts with your exclusion. Would you like an eligible alternative?`,
          `${intent.dishId} mein ${allergen} hai jo aapki exclusion se conflict karta hai. Koi safe option dekhein?`,
        ), { reason: 'ALLERGEN_CONFLICT', cart });
      }
      if (hint === 'CLOSED') {
        return question(t(
          `${intent.dishId} is from a closed restaurant right now. Would you like options from an open restaurant?`,
          `${intent.dishId} wala restaurant abhi closed hai. Open restaurant ke options dekhein?`,
        ), { reason: 'CLOSED', cart });
      }
      if (hint.startsWith('WRONG_CITY:')) {
        const dishCity = hint.split(':')[1];
        return question(t(
          `${intent.dishId} is in ${dishCity}, while your delivery profile is set to ${profile.city}. Would you like options in ${profile.city}?`,
          `${intent.dishId} ${dishCity} mein hai aur aapka profile ${profile.city} par set hai. ${profile.city} ke options dekhein?`,
        ), { reason: 'WRONG_CITY', cart });
      }
      if (hint.startsWith('ETA_EXCEEDED:')) {
        const [, extraMin, totalMin] = hint.split(':');
        return question(t(
          `${intent.dishId} takes ${totalMin} min, which is ${extraMin} ${extraMin === '1' ? 'minute' : 'minutes'} over your ${constraints.max_eta_minutes} min limit. Would you like to relax the time limit?`,
          `${intent.dishId} mein ${totalMin} min lagenge, jo aapki ${constraints.max_eta_minutes} min limit se ${extraMin} min zyada hai. Kya time limit badhayein?`,
        ), { reason: 'ETA_EXCEEDED', cart });
      }
      if (hint.startsWith('BUDGET_EXCEEDED:')) {
        const [, extra, needed] = hint.split(':');
        const rawCap = Math.min(profile.budget ?? Infinity, constraints.budget ?? Infinity);
        const effCap = constraints.budget !== undefined && constraints.strict_budget && constraints.budget - 1 < rawCap
          ? constraints.budget - 1
          : rawCap;
        const note = effCap < rawCap ? ` (under ${money(rawCap)})` : '';
        return question(t(
          `${intent.dishId} totals ${money(Number(needed))}, which is ${money(Number(extra))} over your ${money(effCap)} limit${note}. Would you like a cheaper option or to raise the budget?`,
          `${intent.dishId} ka total ${money(Number(needed))} hai, jo aapki ${money(effCap)} limit${effCap < rawCap ? ` (${money(rawCap)} se kam)` : ''} se ${money(Number(extra))} zyada hai. Sasti dish dekhein ya budget badhayein?`,
        ), { reason: 'BUDGET_EXCEEDED', cart });
      }
    }
    // Before showing an unrelated dish, check if the EXACT requested dish fits with slightly more budget (up to +₹100) or ETA (up to +15 min).
    const effectiveCap = Math.min(profile.budget ?? Infinity, constraints.budget ?? Infinity);
    const canTryBudget = (!cart || !cart.total) && (constraints.budget !== undefined && (profile.budget == null || constraints.budget < profile.budget)) && (intent.dish || intent.dishId);
    const canTryEta = constraints.max_eta_minutes !== undefined && (intent.dish || intent.dishId);
    if (!intentFromText.constraints.exclude_allergens?.length && (canTryBudget || canTryEta) && usedCalls < 6) {
      const relaxed: Constraints = { ...constraints };
      if (canTryEta && constraints.max_eta_minutes !== undefined) relaxed.max_eta_minutes = constraints.max_eta_minutes + 15;
      else if (canTryBudget && constraints.budget !== undefined) {
        relaxed.budget = Math.min(profile.budget ?? Infinity, constraints.budget + 100);
        relaxed.strict_budget = false;
      }
      const exactArgs = searchArgs(relaxed, quantity);
      if (intent.dishId) exactArgs.query = intent.dishId;
      else if (intent.dish) exactArgs.dish_name = intent.dish;
      if (intent.restaurantId) exactArgs.restaurant_id = intent.restaurantId;
      if (intent.restaurant) exactArgs.restaurant_name = intent.restaurant;
      if (cart?.restaurant?.id) exactArgs.restaurant_id = cart.restaurant.id;
      const near = await tool('search_restaurants', exactArgs);
      let nearRows = near.ok ? flatten(near) : [];
      if (intent.dish && !intent.dishId) {
        const phrase = ` ${foodKey(intent.dish)} `;
        nearRows = nearRows.filter(row => ` ${foodKey(row.name)} `.includes(phrase));
      }
      if (intent.dishId) nearRows = nearRows.filter(row => dishId(row) === intent.dishId);
      if (nearRows.length > 0) {
        const picked = safeChoices(nearRows, quantity)[0];
        if (canTryEta && constraints.max_eta_minutes !== undefined && picked.eta_minutes > constraints.max_eta_minutes) {
          const extraMin = picked.eta_minutes - constraints.max_eta_minutes;
          return question(t(
            `Nothing matched ${intent.dish ?? intent.dishId} within ${constraints.max_eta_minutes} min. If you allow ${extraMin} more ${extraMin === 1 ? 'minute' : 'minutes'} (${picked.eta_minutes} min), you can get ${lineText(picked, quantity)}. Would you like to relax the time limit?`,
            `${constraints.max_eta_minutes} minute mein ${intent.dish ?? intent.dishId} nahi mila. Agar sirf ${extraMin} minute aur allow karo (${picked.eta_minutes} min), toh ${lineText(picked, quantity)} mil sakta hai. Kya time limit badhayein?`,
          ), { reason: 'ETA_EXCEEDED', cart });
        }
        if (canTryBudget && Number.isFinite(effectiveCap)) {
          const needed = picked.price * quantity;
          const strictAdjust = constraints.strict_budget ? 1 : 0;
          const extra = Math.max(1, needed - (effectiveCap - strictAdjust));
          return question(t(
            `Nothing matched ${intent.dish ?? intent.dishId} within ${money(effectiveCap)}. If you raise your budget by ${money(extra)} (to ${money(needed)}), you can get ${lineText(picked, quantity)}. Would you like to raise the budget?`,
            `${money(effectiveCap)} mein ${intent.dish ?? intent.dishId} nahi mila. Agar sirf ${money(extra)} budget badhao (${money(needed)} tak), toh ${lineText(picked, quantity)} mil sakta hai. Kya budget badhayein?`,
          ), { reason: 'BUDGET_EXCEEDED', cart });
        }
      }
    }
    return noMatch(intent, constraints, quantity, cart, undefined, Boolean(intentFromText.constraints.exclude_allergens?.length));
  }
  const suggestions = safeChoices(options, quantity);
  const pick = suggestions[0];

  if (intent.action === 'browse') {
    rememberChoices(suggestions, quantity, constraints, false);
    const notes: string[] = [];
    if (Number.isFinite(profile.budget) && intentFromText.constraints.budget !== undefined && intentFromText.constraints.budget > profile.budget) {
      notes.push(t(
        `Note: your saved Profile budget is ${money(profile.budget)}, so only dishes up to ${money(profile.budget)} can be shown or added right now. Raise your Profile budget to ${money(intentFromText.constraints.budget)} to unlock higher-priced options.`,
        `Note: aapka saved Profile budget ${money(profile.budget)} hai, isliye cart safety ke liye abhi sirf ${money(profile.budget)} tak ke options dikhaye hain. ${money(intentFromText.constraints.budget)} wale options ke liye Profile → Budget update kar dein.`,
      ));
    }
    if (cart && cart.total > 0 && constraints.budget !== undefined) {
      const rawMax = Math.min(Number.isFinite(profile.budget) ? profile.budget : Infinity, constraints.budget - Number(Boolean(constraints.strict_budget)));
      if (Number.isFinite(rawMax)) {
        const remaining = Math.max(0, rawMax - cart.total);
        notes.push(t(
          `Your cart already has ${money(cart.total)}, leaving ${money(remaining)} under your ${money(constraints.budget)} cap.`,
          `Aapke cart mein pehle se ${money(cart.total)} hain, isliye ${money(constraints.budget)} limit mein ${money(remaining)} bache hain.`,
        ));
      }
    }
    const heading = mealPeriod ? t(`Ideas for ${mealPeriod}\n`, `${mealPeriod} ke liye ideas\n`) : '';
    const noteBlock = notes.length ? `\n\n${notes.join(' ')}` : '';
    return reply('suggestions', `${heading}${suggestions.map((row, index) => `${index + 1}. ${lineText(row, quantity)}`).join('\n')}${noteBlock}\n\n${t('Which option would you like to add?', 'Kaunsi option cart mein add karni hai?')}`, { suggestions, ...(cart ? { cart } : {}) });
  }

  if (cart?.restaurant?.id && cart.restaurant.id !== pick.restaurant_id) {
    return issue({ code: 'RESTAURANT_CONFLICT' }, cart);
  }

  const updated = await apply(pick, quantity, 'add');
  if (!updated.ok) return issue(updated, cart);
  memory.focus = dishId(pick);
  const facts = eligibilityText(pick, profile, constraints);
  const lead = `${lineText(pick, quantity)}${facts ? `\n${facts}` : ''}.`;
  return previewCart(updated.cart, lead);
}
