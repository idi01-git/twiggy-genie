import { approvalOverride, confirmed, declined, foodKey, inherentAllergen, parseIntent, type Constraints, type Intent } from './genie/intent.js';
import { extractIntent, localModel, type ModelInfo } from './genie/model.js';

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
  hinge?: boolean;
  pendingQuantity?: number;
  // Hydrate preferences from conversations saved before meal preferences were persisted directly.
  pendingIntent?: Intent;
  pendingRestrictions?: Constraints;
  unresolvedRestriction?: boolean;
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
  return named ?? (/\b(?:meal|food|right now|now|today)\b/i.test(text) ? mealPeriodAt(new Date()) : undefined);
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

function selectedChoice(text: string, pending?: PendingChoice) {
  if (!pending) return undefined;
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

function rememberRestrictions(memory: GenieMemory, intent: Intent) {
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
  if (Object.keys(updates).length) memory.pendingRestrictions = constraintsFor(prior, updates);
}

function hasNewRestrictions(stored: Constraints, desired: Constraints) {
  return (Object.keys(desired) as (keyof Constraints)[]).some(key => key === 'exclude_allergens'
    ? desired.exclude_allergens?.some(allergen => !stored.exclude_allergens?.includes(allergen))
    : desired[key] !== stored[key]);
}

function combineMealConstraints(stored: Constraints, remembered: Constraints, explicit: Constraints): Constraints {
  const combined = constraintsFor(stored, remembered);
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

export async function chat(text: string, state: Json, profile: Json, call: Call): Promise<ChatResult> {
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
  const reply = (kind: Kind, body: string, data: Partial<ChatResult> = {}): ChatResult => ({ kind, reply: body, model, ...data });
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

  async function noMatch(intent: Intent, constraints: Constraints, quantity: number, cart?: Json, inherent?: string): Promise<ChatResult> {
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
    const exclusion = excluded.length ? ` with your ${excluded.join(', ').replaceAll('_', ' ')} exclusions` : '';
    const base = inherent
      ? `${item} conflicts with your ${inherent.replaceAll('_', ' ')} exclusion.`
      : `I couldn’t find ${item} in ${city}${limit}${exclusion}.`;
    const reason = inherent ? 'ALLERGEN_CONFLICT' : 'NO_MATCH';
    const args = searchArgs(constraints, quantity);
    applyRemainingBudget(args, profile, cart);
    const rest = cart?.restaurant?.id ?? getRows(cart)[0]?.restaurant_id;
    if (rest) args.restaurant_id = rest;
    const eligible = await tool('search_restaurants', args);
    const rows = safeChoices(flatten(eligible), quantity);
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
  const usualRequested = /\b(?:my usual(?: order| meal)?|the usual)\b/i.test(raw);
  const explicitUsualOrder = /^(?:(?:please|can you|could you)\s+)*(?:order|reorder|add|get me)\b/i.test(raw) &&
    !/\b(?:wait|hold on|not yet|do not|don['’]t|mat karo|ruk jao)\b/i.test(raw);
  const mealPeriod = usualRequested ? undefined : requestedMealPeriod(raw);
  if (intentFromText.hinglish) memory.hinge = true;

  if (/^(?:please\s+)?(?:clear|reset) (?:my |the )?(?:remembered )?meal preferences[.!]?$/i.test(raw)) {
    delete memory.choices;
    delete memory.pendingQuantity;
    delete memory.pendingIntent;
    delete memory.pendingRestrictions;
    delete memory.unresolvedRestriction;
    return reply('message', t('I cleared the remembered meal preferences. Saved profile and cart restrictions still apply.', 'Meal preferences reset ho gayi hain. Profile aur cart ki saved restrictions abhi bhi lagu hain.'));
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

  if (memory.pendingIntent) {
    rememberRestrictions(memory, memory.pendingIntent);
    delete memory.pendingIntent;
  }
  if (!['track', 'cancel'].includes(intentFromText.action)) rememberRestrictions(memory, intentFromText);
  if (intentFromText.unknownRestriction) memory.unresolvedRestriction = true;
  else if (intentFromText.constraints.exclude_allergens?.length && /^(?:i meant|i mean|mera matlab)\b/i.test(raw)) delete memory.unresolvedRestriction;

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
      delete memory.focus;
      delete memory.pendingRestrictions;
      delete memory.unresolvedRestriction;
      return reply('order', t(`Order placed for ${money(order.total)}. You can ask me to track it.`, `${money(order.total)} ka order place ho gaya. Tracking ke liye pooch sakte hain.`), { order });
    }
    const live = await tool('view_cart');
    return issue(result, live.cart);
  }

  let intent = intentFromText;
  const chosen = selectedChoice(raw, memory.choices);
  if (chosen && memory.choices) {
    const source = memory.choices.replaceId;
    intent = {
      action: source ? 'swap' : 'order', constraints: memory.choices.constraints, quantity: chosen.quantity ?? memory.choices.quantity, source,
      dish: foodKey(chosen.name), dishId: chosen.id, restaurantId: chosen.restaurantId, hinglish: intent.hinglish,
    };
  } else if (confirmed(raw)) {
    if (memory.unresolvedRestriction) return question(t('Which listed allergen did you mean?', 'Kaunsa listed allergen tha?'), { reason: 'UNKNOWN_RESTRICTION' });
    const live = await tool('view_cart');
    if (getRows(live.cart).length === 0) return question(t('What would you like to add to your cart?', 'Cart mein kya add karna hai?'));
    return reply('message', t('Say “review my cart” to get a fresh quote before checkout.', 'Checkout se pehle fresh quote ke liye “review my cart” likhein.'), { cart: live.cart });
  }
  delete memory.choices;

  if (mealPeriod && ['order', 'browse', 'constraints'].includes(intent.action)) {
    const genericWords = new Set(['recommendations', 'recommendation', 'ideas', 'right', 'should', 'can', 'could', 'i', 'eat', 'get', 'have', 'for', 'would', 'like', 'to', 'of']);
    const genericDish = intent.dish?.split(' ').every(word => genericWords.has(word));
    intent = { ...intent, action: 'browse', ...(genericDish ? { dish: undefined } : {}) };
  }

  if (memory.unresolvedRestriction && !['track', 'cancel', 'cart', 'remove'].includes(intent.action)) {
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

  if (!usualRequested && !mealPeriod && !intent.dish && !intent.dishId && !intent.cuisine && !intent.restaurant && !intent.restaurantId && !intent.light &&
      !Object.keys(intent.constraints).length && ['order', 'browse'].includes(intent.action)) {
    if (intent.quantity) memory.pendingQuantity = intent.quantity;
    const extracted = await extractIntent(raw, intent);
    intent = extracted.intent;
    model = extracted.model;
    if (!intent.dish) return question(t('What dish or cuisine are you in the mood for?', 'Kaunsi dish ya cuisine khani hai?'));
  }

  let cart: Json | undefined;
  let usual: Json | undefined;
  if (intent.action !== 'browse' || usualRequested) {
    const live = await tool('view_cart', usualRequested ? { include_usual: true } : {});
    if (!live.ok || !live.cart) return issue(live);
    cart = live.cart;
    usual = live.usual;
  }
  const rows = getRows(cart);
  if (rows.length === 0 && cart) delete memory.focus;
  const stored = constraintsFor(cart?.constraints);
  const remembered = combineMealConstraints(chosen ? intent.constraints : {}, memory.pendingRestrictions ?? {}, {});
  const constraints = combineMealConstraints(stored, remembered, intentFromText.constraints);
  const apply = async (target: Json, quantity: number, mode: string, replaceDishId?: string) => tool('add_to_cart', {
    dish_id: dishId(target), quantity, ...(mode !== 'add' ? { mode } : {}),
    ...(replaceDishId ? { replace_dish_id: replaceDishId } : {}),
    ...(cart ? { cart_version: cart.version } : {}), constraints,
  });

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
    return reply('message', `${rows.map(row => lineText(row, row.quantity)).join('\n')}\n\n${t('Cart total', 'Cart total')} ${money(cart!.total)}.`, { cart });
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
      if (!intent.lessSpicy && !intent.dish && !intent.dishId) {
        return question(t(`What should I swap in for ${line.name}?`, `${line.name} ki jagah kaunsi dish chahiye?`), { cart });
      }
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

  const quantity = intent.quantity ?? memory.pendingQuantity ?? 1;
  delete memory.pendingQuantity;
  const excluded = [...new Set([...profileAllergens(profile), ...(constraints.exclude_allergens ?? [])])];
  const forbidden = intent.dish && inherentAllergen(intent.dish, excluded);
  if (forbidden) return noMatch(intent, constraints, quantity, cart, forbidden);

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
  if (intent.restaurant) options = options.filter(row => foodKey(row.restaurant_name) === foodKey(intent.restaurant!));
  if (intent.light && !intent.dish && !intent.sort) {
    const light = /\b(?:salad|sprouts|idli|upma|millet|khichdi)\b/i;
    options = options.sort((a, b) => Number(light.test(b.name)) - Number(light.test(a.name)));
  }
  if (mealPeriod && !intent.sort) {
    const mealFit = mealDishes[mealPeriod];
    options.sort((a, b) => Number(mealFit.test(b.name)) - Number(mealFit.test(a.name)));
  }
  // Retry conversational search misses only. Keep all commerce filters and never
  // convert a model interpretation into consent to change the cart.
  if (!options.length && intent.dish && !intent.dishId && !intent.restaurant && !intent.restaurantId &&
      model.provider === 'local' && ['order','browse'].includes(intent.action) &&
      intent.dish.split(' ').length >= 3 && !/\b(?:no|not|without|avoid|except|free|exclude|bina|nahi)\b/i.test(raw)) {
    const extracted = await extractIntent(raw, intent);
    model = extracted.model;
    const term = extracted.intent.dish;
    if (extracted.intent.action === 'browse' && term && term !== intent.dish &&
        !inherentAllergen(term, excluded)) {
      const retry = await tool('search_restaurants', { ...params, dish_name: term });
      if (retry.ok) {
        options = flatten(retry).filter(row => ` ${foodKey(row.name)} `.includes(` ${term} `));
        if (options.length) intent = extracted.intent;
      }
    }
  }
  if (!options.length) return noMatch(intent, constraints, quantity, cart);
  const suggestions = safeChoices(options, quantity);
  const pick = suggestions[0];

  if (intent.action === 'browse') {
    rememberChoices(suggestions, quantity, constraints, false);
    const heading = mealPeriod ? t(`Ideas for ${mealPeriod}\n`, `${mealPeriod} ke liye ideas\n`) : '';
    return reply('suggestions', `${heading}${suggestions.map((row, index) => `${index + 1}. ${lineText(row, quantity)}`).join('\n')}\n\n${t('Which option would you like to add?', 'Kaunsi option cart mein add karni hai?')}`, { suggestions });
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
