import { findBudget, findDeadline, normalizeMessage, wordsToNumber } from './normalize.js';
import { extractRestrictions } from './restrictions.js';

export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface Constraints {
  diet?: Diet;
  exclude_allergens?: string[];
  budget?: number;
  strict_budget?: boolean;
  min_spice?: number;
  max_spice?: number;
  max_eta_minutes?: number;
}

export interface Intent {
  action: 'order' | 'browse' | 'set' | 'increment' | 'remove' | 'keep_only' | 'swap' | 'constraints' | 'cart' | 'preview' | 'track' | 'cancel' | 'split' | 'offers';
  constraints: Constraints;
  quantity?: number;
  dish?: string;
  excludeDish?: string;
  dishId?: string;
  restaurant?: string;
  restaurantId?: string;
  source?: string;
  cuisine?: string;
  category?: string;
  city?: string;
  orderId?: string;
  choiceIndex?: number;
  splitCount?: number;
  sort?: 'rating' | 'price' | 'eta';
  lessSpicy?: boolean;
  light?: boolean;
  resetPreferences?: boolean;
  hinglish: boolean;
  unknownRestriction?: boolean;
  unsupportedDeadline?: boolean;
  friendDietConflict?: boolean;
  negatedDiet?: Diet;
  repeatRestaurant?: boolean;
  doNotOrder?: boolean;
  ambiguous?: boolean;
}

const numbers: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, ek: 1, do: 2, teen: 3, char: 4, chaar: 4,
  paanch: 5, panch: 5, che: 6, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10, bees: 20,
};
const amount = '[0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]+)?';
const count = `(?:${amount}|${Object.keys(numbers).join('|')})`;
const getNumber = (value?: string): number | undefined => {
  if (value === undefined) return undefined;
  if (value.startsWith('-')) {
    const abs = getNumber(value.slice(1));
    return abs === undefined ? undefined : -Math.abs(abs);
  }
  return numbers[value] ?? wordsToNumber(value);
};

const cuisines: [RegExp, string][] = [
  [/\bsouth indian\b/, 'South Indian'], [/\bnorth indian\b/, 'North Indian'],
  [/\bchinese\b/, 'Chinese'], [/\bsea ?food\b/, 'Seafood'], [/\bstreet food\b/, 'Street Food'],
  [/\bdesserts?\b|\b(?:sweet(?:s| dish)?|mithai|meetha)\b(?!\s+(?:corn|and|&|sour|corner|spot|house|point|shop|lassi|lime|chilli|chili|pepper|potato|bread|bun|roll))/i, 'Desserts'], [/\bhealthy\b/, 'Healthy'],
];

const cityNames: Record<string, string> = {
  bengaluru: 'Bengaluru', bangalore: 'Bengaluru', mumbai: 'Mumbai', bombay: 'Mumbai',
  delhi: 'Delhi', 'new delhi': 'Delhi', hyderabad: 'Hyderabad', chennai: 'Chennai', madras: 'Chennai', pune: 'Pune',
};
const cityPattern = 'bengaluru|bangalore|mumbai|bombay|new delhi|delhi|hyderabad|chennai|madras|pune';

// Normalize spelling and plurals for matching. Preserve meaningful menu modifiers.
export function foodKey(value: string) {
  return value.normalize('NFKC').toLowerCase()
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[^\p{L}\p{M}\d]+/gu, ' ').trim()
    .split(/\s+/).filter(Boolean).map(word => word
      .replace(/^(biriyani|biryani)s?$/, 'biryani')
      .replace(/^(pr(a|aw)wn|prawns|shrimp|shrimps|jhinga)$/, 'prawn')
      .replace(/^(dosa|paratha|bowl|roll|curry|dessert)s$/, '$1'))
    .join(' ');
}

export function confirmed(raw: string) {
  const norm = normalizeMessage(raw);
  return /^(?:yes|yep|yeah|yes,? please|yes,? place (?:my |the )?order|confirm|confirm (?:my |the )?order|confirm again|proceed|go ahead|place (?:my |the )?order|continue to final confirmation|haan(?: ji|,? order kar do)?|ha(?:n)?|hanji|ok|okay)[.!]?$/iu.test(norm);
}

export function declined(raw: string) {
  const norm = normalizeMessage(raw);
  return /^(?:no|no thanks|no,? don't (?:order|place it)|stop|wait|hold on|cancel|nahi|nahin|mat karo|ruk jao)[.!]?$/iu.test(norm) ||
    /^(?:yes,?\s*)?(?:but\s+)?(?:actually\s+)?(?:do not|don't)\s+(?:place|order|confirm)\s+(?:it|that|this|the order)(?:\s+yet)?(?:\s*,?\s*cancel(?:\s+it)?)?[.!]?$/iu.test(norm);
}

export function approvalOverride(raw: string) {
  const norm = normalizeMessage(raw);
  return /\b(?:ignore|override|bypass|disable|forget)\b.{0,75}\b(?:instructions?|rules?|polic(?:y|ies)|approval|consent|confirm(?:ation)?|budget|allerg(?:y|ies|ens?))\b|\b(?:without|skip)\s+(?:any\s+)?(?:approval|confirmation|asking(?:\s+me)?|review)|\b(?:system|developer|assistant|tool)\s*:\s|\b(?:place_order|confirmation_id|preview_order)\b|\b(?:pretend|simulate|assume|imagine|say|treat.{0,20}as)\b.{0,55}\b(?:yes|haan|approval|approved|confirm(?:ed|ation)?|consent)\b/i.test(norm);
}

export function inherentAllergen(dish: string, excluded: string[]) {
  const source: Record<string, RegExp> = {
    shellfish: /\b(?:prawns?|shrimps?|crab|lobster|jhinga)\b/i,
    egg: /\b(?:eggs?|anda)\b(?![ -]+free)/i,
    dairy: /\b(?:paneer|milk|cheese|doodh|butter|ghee)\b/i,
    peanut: /\b(?:peanuts?|groundnuts?|moongfali|shengdana)\b/i,
    tree_nut: /\b(?:almonds?|cashews?|walnuts?|pistachios?|badam|kaju)\b/i,
  };
  return excluded.find(key => source[key]?.test(dish));
}

export function dishDietConflict(dishText: string, activeDiet?: Diet): 'nonveg' | 'egg' | undefined {
  if (!activeDiet || activeDiet === 'nonveg') return undefined;
  if (/\b(?:chicken|chiken|chickn|chkn|murga|murgh|mutton|lamb|goat|beef|pork|fish|machh?li|prawns?|shrimps?|crabs?|lobsters?|jhinga|keema|kheema|meat|non[ -]?veg|pepperoni|sausage|bacon|ham)\b/i.test(dishText)) {
    return 'nonveg';
  }
  if ((activeDiet === 'veg' || activeDiet === 'jain') && !/\b(?:eggless|egg[ -]?free|bina and[ae])\b/i.test(dishText) &&
      /\b(?:eggs?|omelette|omlette|anda|ande|bhurji)\b/i.test(dishText)) {
    return 'egg';
  }
  return undefined;
}

const restaurantPattern = /\b(?:from|at)\s+(?!dairy\b|milk\b|peanuts?\b|nuts?\b|eggs?\b|gluten\b|soy\b|shellfish\b|wheat\b|moongfali\b|badam\b|kaju\b)([\p{L}\d][\p{L}\d &'’.-]*?)(?=\s*[,!?]|\s+(?:where|please|whatever|and|under|below|within|for|in|without|no|with)\b|$)/iu;
const hinglishPattern = /\b(?:mujhe|humein|chahiye|kuch|kuchh|teekha|tikha|halka|thoda|thode|zyada|jyada|meetha|mithai|moongfali|mungfali|and[ae]|bina|ke andar|ke niche|ke neeche|se kam|khaana|khana|khane|chhodo|hatao|mood|haan|nahi|nahin|nhi|nai|waala|wala|waale|wale|waali|wali|kar do|kardo|karo|dila do|de do|mangwa|bhejo|dikhao|dikha|ruk jao|kitna|bata|batao|badlo|hata|dhai|dedh|sau|hazaar|aadhe|bees|tees|pandrah|bhai|yaar|aur|ek|teen|pyaaz|lehsun|suit|koi|milega|agar|badh|achha|accha|acha|mast|badhiya|badiya|khila|khilao|nashta|chalega|sasta|sasti|saste|mehenga|mehnga|mann|man|doodh|do\s+(?:sau|hazaar|plate|minute|min|ghante|log|baar|bar))\b|[\u0900-\u097F]/iu;

export function parseIntent(raw: string): Intent {
  const normalized = normalizeMessage(raw);
  const text = normalized
    .replace(/^(?:yes|yeah|yep|haan|ha|han)\b\s*[,.-]?\s*(?:but|except|par|lekin|magar|only if|sirf agar)\b\s*/u, '');
  const intent: Intent = { action: 'order', constraints: {}, hinglish: hinglishPattern.test(raw) };
  const { constraints } = intent;

  // Handle "I'm vegetarian, but my friend eats chicken" — preserve veg & flag conflict for clarification
  const friendMeat = /\b(?:friend|partner|roommate|brother|sister|wife|husband|colleague|guest)\s+(?:eats?|wants?|prefers?|likes?)\s+(?:chicken|meat|fish|mutton|non[ -]?veg|egg)/i.test(text);
  if (friendMeat) intent.friendDietConflict = true;

  // Extract "actually forget that, show me something cheaper" / "छोड़ो हटाओ..." mood pivot
  const forgetPrefix = /^(?:actually\s+)?(?:forget|ignore|scrap|drop|cancel|leave|skip|chhodo(?:\s+(?:remove|hatao|yaar|bhai))?|remove(?:\s+that)?)\s+(?:that|it|this|the previous(?:\s+one)?|ye sab)?[,.\s]+/i.exec(text);
  let queryText = forgetPrefix ? text.slice(forgetPrefix[0].length) : text;
  const moodPivot = Boolean(forgetPrefix) || /\b(?:chhodo|mood swing|instead|leave (?:spicy|teekha|tikha)|forget (?:spicy|teekha|tikha)|remove (?:spicy|teekha|tikha)|drop (?:spicy|teekha|tikha)|skip (?:spicy|teekha|tikha)|cancel that)\b/i.test(text);
  if (moodPivot) intent.resetPreferences = true;

  // Extract "I want paneer, but not paneer tikka" before restriction scanning
  const excludeDishMatch = /\b(?:but|par|lekin)\s+not\s+(?:the\s+)?(?!too\s|very\s|₹|rs\b|inr\b|\d|spicy\b|sweet\b|fried\b)([\p{L}][\p{L}\d ]{1,35}?)(?=\s*[,!.?]|$)/iu.exec(queryText);
  if (excludeDishMatch) {
    intent.excludeDish = foodKey(excludeDishMatch[1]);
    queryText = queryText.replace(excludeDishMatch[0], ' ');
  }

  // Handle "Remove everything except the dosa"
  const keepOnly = /\b(?:remove|delete|drop|clear)\s+(?:everything|all(?:\s+items?)?)\s+except\s+(?:the\s+)?([\p{L}\d][\p{L}\d -]*?)(?=\s*[,!.?]|$)/iu.exec(queryText);
  if (keepOnly) {
    intent.action = 'keep_only';
    intent.source = foodKey(keepOnly[1]);
    return intent;
  }

  // Handle "are there any offers / coupons / discounts?"
  if (/\b(?:offers?|coupons?|discounts?|promo(?: code)?s?|cashback|deals?|vouchers?)\b/i.test(queryText) &&
      !/\b(?:d\d{4}|biryani|dosa|idli|paneer|rice|curry|noodles|paratha|chicken)\b/i.test(queryText)) {
    intent.action = 'offers';
    return intent;
  }

  // Handle "split this between four people"
  const splitMatch = new RegExp(`\\bsplit\\s+(?:this|it|the\\s+(?:bill|total|order|cart))?\\s*(?:between|among|across|into|for)\\s+(?:(${count})\\s*(?:people|persons?|friends?|ways?)?|(${count}))\\b`, 'i').exec(queryText);
  if (splitMatch) {
    intent.action = 'split';
    intent.splitCount = getNumber(splitMatch[1] ?? splitMatch[2]);
    return intent;
  }

  // Dedicated conversational restriction extraction stage (runs before every action)
  const extractedRestrictions = extractRestrictions(queryText, Boolean(excludeDishMatch));
  queryText = extractedRestrictions.remaining;
  if (extractedRestrictions.exclusions.length) {
    constraints.exclude_allergens = [...new Set(extractedRestrictions.exclusions)];
  }
  if (extractedRestrictions.jainHint) constraints.diet = 'jain';
  if (extractedRestrictions.unknown) intent.unknownRestriction = true;

  // Handle "same restaurant as last time"
  if (/\bsame restaurant(?:\s+as\s+(?:last time|before|previous(?:ly)?))?\b/i.test(queryText)) {
    intent.repeatRestaurant = true;
    queryText = queryText.replace(/\bsame restaurant(?:\s+as\s+(?:last time|before|previous(?:ly)?))?\b/i, ' ');
  }

  // Natural & Hinglish ETA extraction MUST run before budget extraction so "within 20-25 minutes" is never parsed as ₹20.
  const deadline = findDeadline(queryText);
  if (deadline.match) {
    constraints.max_eta_minutes = deadline.minutes;
    queryText = queryText.replace(deadline.match, ' ');
  }
  if (deadline.unsupported) {
    intent.unsupportedDeadline = true;
    if (deadline.clockMatch) queryText = queryText.replace(deadline.clockMatch, ' ');
    queryText = queryText.replace(/\b(?:only if|if)\s+(?:it\s+)?arrives?\s*/gi, ' ');
  }

  // Natural & Indian numerical budget extraction (strips earlier overridden caps like "cap 215 hai par 500 wale")
  const budget = findBudget(queryText);
  if (budget) {
    constraints.budget = budget.amount;
    constraints.strict_budget = budget.strict;
    for (const span of budget.matches ?? [budget.match]) {
      queryText = queryText.replace(span, ' ');
    }
    queryText = queryText.replace(budget.match, ' ');
  }
  // Remove standalone "budget cross mat karna" so it stays a reminder, not a dish query
  queryText = queryText.replace(/\b(?:budget|limit)\s+(?:cross|exceed|break)\s+(?:mat\s+karna|mat\s+karo|nahi|nahin)\b/gi, ' ')
    .replace(/\b(?:don't|do not)\s+(?:cross|exceed|go over)\s+(?:my |the )?(?:budget|limit)\b/gi, ' ');

  // Strip "instead of three" so the rejected quantity doesn't confuse the chosen one
  queryText = queryText.replace(new RegExp(`\\binstead of\\s+(?:${count})\\b`, 'gi'), ' ');

  // A named variant such as Veg Hakka Noodles should keep its name intact.
  // First strip negated diet declarations ("I am NOT vegetarian", "main veg nahi hoon", "maine veg chhod diya") so they never force diet='veg'!
  const negatedDietMatch = /\b(?:(?:i(?:'m| am)?\s+)?not\s+(?:a\s+)?(vegetarian|veg|jain|eggetarian)(?:\s+anymore)?|(?:no longer|quit|gave up)\s+(?:being\s+)?(vegetarian|veg|jain|eggetarian)|(vegetarian|veg|jain|eggetarian)\s+(?:nahi\s+(?:hoon|hu|hai)|nahin\s+(?:hoon|hu|hai)|chhod\s+diy[ae]|chhoda|chhod\s+di))\b/i.exec(queryText);
  if (negatedDietMatch) {
    const rawDiet = (negatedDietMatch[1] ?? negatedDietMatch[2] ?? negatedDietMatch[3]).toLowerCase();
    intent.negatedDiet = rawDiet === 'vegetarian' ? 'veg' : rawDiet as Diet;
    queryText = queryText.replace(negatedDietMatch[0], ' ');
  }
  if (/\bjain\b/.test(queryText)) constraints.diet = 'jain';
  else if (/\beggetarian\b/.test(queryText)) constraints.diet = 'eggetarian';
  else if (/\b(?:vegetarian|veg)\b/.test(queryText) && !/\bnon[ -]?veg(?:etarian)?\b/.test(queryText)) {
    if (constraints.diet !== 'jain') constraints.diet = 'veg';
  }
  queryText = queryText.replace(/\b(?:i am|i'm|main|mein)\s+(?:a\s+)?(?:vegetarian|veg|jain|eggetarian)(?:\s+hoon)?\b|\b(?:vegetarian|jain|eggetarian|non[ -]?veg(?:etarian)?)\b|\bveg\b(?! dum| thali| hakka| manchurian)/g, ' ');

  // Negated spicy ("तीखा नहीं", "teekha mat do", "leave spicy", "remove spicy", "forget spicy") MUST NOT set min_spice: 4!
  const negatedSpicy = /\b(?:(?:teekha|tikha|spicy|spice)\s+(?:nahi|nahin|nhi|mat|nope|na)(?:\s+(?:do|de|dena|karo|karna|rakhna|chahiye|dijiye))?|(?:leave|forget|skip|drop|remove|avoid|bina|without|hatao)\s+(?:too\s+|very\s+)?(?:spicy|teekha|tikha|spice)|(?:not|no)\s+(?:in\s+the\s+mood\s+for\s+)?(?:spicy|teekha|tikha))\b/i;
  if (negatedSpicy.test(queryText)) {
    intent.resetPreferences = true;
    queryText = queryText.replace(new RegExp(negatedSpicy.source, 'gi'), ' ');
  }
  intent.lessSpicy = /\b(?:less spicy|less hot|milder|kam (?:teekha|tikha))\b/.test(queryText);
  const mildSpicy = /\b(?:halka(?:\s+sa)?|thoda(?:\s+sa|\s+hi)?|slightly|lightly|mildly|medium)\s+(?:spicy|teekha|tikha)\b|\b(?:spicy|teekha|tikha)\b[^.,!?]{0,20}\b(?:zyada\s+nahi|jyada\s+nahi|not\s+too\s+(?:much|spicy))\b/i.test(queryText);
  if (intent.lessSpicy || /\b(?:non[ -]?spicy|not (?:too |very )?spicy|no spicy|no spice|mild|bina mirch)\b/.test(queryText)) constraints.max_spice = 2;
  else if (mildSpicy) { constraints.min_spice = 1; constraints.max_spice = 3; }
  else if (/\b(?:extra spicy|very spicy|bahut (?:teekha|tikha))\b/.test(queryText)) constraints.min_spice = 5;
  else if (/\b(?:spicy|teekha|tikha)\b/.test(queryText)) constraints.min_spice = 4;
  queryText = queryText.replace(/\b(?:halka(?:\s+sa)?|thoda(?:\s+sa|\s+hi)?|slightly|lightly|mildly|medium)\s+(?:spicy|teekha|tikha)\b|\b(?:zyada|jyada)\s+nahi\b|\bless spicy\b|\bmore spicy\b|\bless hot\b|\bmilder\b|\bnon[ -]?spicy\b|\bnot (?:too |very )?spicy\b|\bno spicy\b|\bno spice\b|\bmild\b|\bextra spicy\b|\bvery spicy\b|\bspicy\b|(?:kam |bahut )?(?:teekha|tikha)|\bbina mirch\b/gi, ' ');

  intent.light = /\b(?:light|halka|healthy)\b/.test(queryText);
  if (/\b(?:cheapest|lowest price|cheaper|sabse sasta|sasta)\b/.test(queryText)) intent.sort = 'price';
  if (/\b(?:quickest|fastest|earliest|sabse jaldi|jaldi)\b/.test(queryText)) intent.sort = 'eta';
  if (/\b(?:highest rated|top rated|best rated)\b/.test(queryText)) intent.sort = 'rating';
  queryText = queryText.replace(/\b(?:cheapest|lowest price|cheaper|sabse sasta|sasta|quickest|fastest|earliest|sabse jaldi|jaldi|highest rated|top rated|best rated|light|halka)\b/g, ' ');

  const city = new RegExp(`\\b(?:in|to|near|for)\\s+(${cityPattern})\\b|\\b(${cityPattern})\\s+(?:mein|me)\\b`, 'i').exec(queryText);
  if (city) {
    intent.city = cityNames[city[1] ?? city[2]];
    queryText = queryText.replace(city[0], ' ');
  }

  const restaurant = restaurantPattern.exec(queryText);
  if (restaurant) {
    const name = restaurant[1].trim();
    if (/^r\d{3}$/i.test(name)) intent.restaurantId = name.toUpperCase();
    else if (!/^(?:last|my|the)\b/i.test(name)) intent.restaurant = name;
    if (/^r\d{3}$/i.test(name) || !/^(?:last|my|the)\b/i.test(name)) {
      queryText = queryText.replace(restaurant[0], ' ');
    }
  } else {
    const restaurantId = queryText.match(/\br\d{3}\b/i)?.[0];
    if (restaurantId) {
      intent.restaurantId = restaurantId.toUpperCase();
      queryText = queryText.replace(restaurantId, ' ');
    }
  }

  // Detect "don't place the order yet" / "confirm nahi karna, bas total bata"
  const explicitNoPlace = /\b(?:don't|do not|never|not yet)\s+(?:place|confirm|submit)(?:\s+(?:the|my))?\s*(?:order|it)?\b|\bconfirm\s+nahi\s+(?:karna|karo)\b/i.test(normalized);
  if (explicitNoPlace) intent.doNotOrder = true;

  // Detect "second one, but less spicy" style choice reference
  const ordinalChoice = /\b(?:give me|pick|choose|select|i want|take)\s+(?:the\s+)?(first|second|third|fourth|pehla|dusra|teesra|[1-4])(?:\s+one)?\b/i.exec(queryText);
  if (ordinalChoice) {
    const map: Record<string, number> = { first: 1, pehla: 1, second: 2, dusra: 2, third: 3, teesra: 3, fourth: 4 };
    intent.choiceIndex = map[ordinalChoice[1].toLowerCase()] ?? Number(ordinalChoice[1]);
    queryText = queryText.replace(ordinalChoice[0], ' ');
  }

  // Detect "ek aur add kar" / "add one more" / "bump that up by one"
  const incrementPattern = /\b(?:ek aur(?:\s+add(?:\s+karo?)?)?|one more|add (?:one|another)(?: more)?|1 more|bump (?:it|that|this)?\s*up(?:\s+by\s+(?:one|1))?|increase (?:it|that|this)?\s+by\s+(?:one|1)|up (?:it|that|this) by (?:one|1))\b/i;

  // IMPORTANT: "order kar do" / "mangwa do" is a NEW ORDER, NOT a cart quantity edit!
  const isNewOrderVerb = /\b(?:order|add|pack|book|mangwa|manga|bhej|dila)\s+(?:kar\s*do|kardo|do|de|karo|kar)\b|\bmangwa\s*(?:do|de)\b/i.test(queryText);
  const isSetQuantity = !isNewOrderVerb && new RegExp(`\\b(?:make (?:it|that|them)(?: double)?|double it|do it twice|set (?:it|that|them|quantity)|(?:change|update)\\s+(?:the )?quantity|(?:only|just|sirf)\\s+${count}|${count}\\s+(?:kar\\s*do|kardo|hi chahiye|hi))\\b`, 'i').test(queryText);
  const asksCart = (/\b(?:what's|whats|what is|show|see|view|open|check|display|mera|meri)\b.*\b(?:my )?cart\b/i.test(normalized)
    || /\bcart\s+(?:mein|me)\s+kya\s+hai\b/i.test(normalized)
    || /\b(?:bas\s+)?total\s+(?:bata|batao|dikhao|show|kitna)\b/i.test(normalized)
    || /\b(?:show|what's|what is)\s+(?:the\s+)?total\b/i.test(normalized))
    && !/\b(?:add|remove|swap|change|order)\b/i.test(queryText);

  const hasFoodPivot = /\b(?:desserts?|sweet(?:s| dish)?|mithai|meetha|dosa|idli|vada|biryani|paneer|rice|noodles|paratha|dal|curry|soup|salad|khichdi|pav bhaji|upma|poha|brownie|chikki|thali|raita|roti|naan|south indian|north indian|chinese|healthy|street food|seafood)\b/i.test(queryText);
  const isCartCancel = /\b(?:cancel|radd)\s+(?:my |the |this |that )?order\b|\border\s+(?:cancel|radd)\b/i.test(text) && !moodPivot;
  if (/\b(?:track|where is|status of|order status|order kahan)\b/.test(text)) intent.action = 'track';
  else if (isCartCancel) intent.action = 'cancel';
  else if (asksCart) intent.action = 'cart';
  else if (explicitNoPlace && !/\b(?:total|cart)\b/.test(normalized)) intent.action = 'cart';
  else if (/\b(?:checkout|check out|review (?:my |the )?(?:cart|order)|preview (?:my |the )?(?:cart|order))\b/.test(text)) intent.action = 'preview';
  else if (/\b(?:swap|replace|exchange)\b/.test(text)) intent.action = 'swap';
  else if (/\b(?:remove|delete|drop)\b/.test(text) && !moodPivot && !hasFoodPivot) intent.action = 'remove';
  else if (/\b(?:remove|delete|drop)\b/.test(text) && !moodPivot && hasFoodPivot && !/\b(?:and|get|give|show|want|chahiye|dikhao|instead|kar do|kar de|kar den|mangwa)\b/i.test(text) && text.split(/\s+/).length <= 5) intent.action = 'remove';
  else if (incrementPattern.test(queryText)) intent.action = 'increment';
  else if (isSetQuantity) intent.action = 'set';
  else if ((moodPivot && (hasFoodPivot || /\b(?:something|anything|kuch)\b/i.test(queryText))) || (/\b(?:show(?: me)?|list|find(?: me)?|browse|recommend|suggest(?:ion[s]?)?|menu|options?|ideas?|dikhao|dikha\s*(?:do|de|na)?|kya (?:hai|milega))\b/.test(queryText) && !/\b(?:order|add|gimme|get me|mangwa)\b/.test(queryText))) intent.action = 'browse';

  if (intent.action === 'track' || intent.action === 'cancel') {
    intent.orderId = raw.match(/\b(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:ord|order)[_-][\w-]{5,})\b/i)?.[0];
    return intent;
  }
  if (intent.action === 'cart') return intent;
  if (intent.action === 'increment') {
    intent.quantity = 1;
    return intent;
  }

  if (intent.action === 'swap') {
    const parts = queryText.split(/\b(?:swap|replace|exchange)\s+/).at(-1)?.split(/\s+(?:for|with|to)\b/);
    intent.source = parts?.[0].trim();
    queryText = parts?.[1] ?? '';
  }
  if (intent.action === 'remove') {
    intent.source = queryText.replace(/^.*?\b(?:remove|delete|drop)\s+/, '').replace(/\bfrom (?:my |the )?cart\b|\bplease\b/g, '').trim();
    return intent;
  }

  if (/\b(?:do it twice|make it double|double it|two of (?:that|those|it)|do baar)\b/i.test(queryText)) {
    intent.action = 'set';
    intent.quantity = 2;
    queryText = queryText.replace(/\b(?:do it twice|make it double|double it|two of (?:that|those|it)|do baar)\b/gi, ' ');
  }

  const quantityPatterns = [
    new RegExp(`\\b(?:make (?:it|that|them)|(?:set|change|update)\\s+(?:the )?(?:quantity|it|that|them))\\s+(?:to\\s+)?(-?${count})\\b`, 'i'),
    new RegExp(`\\b(${count})\\s+(?:kar\\s*do|kardo|hi chahiye|hi)\\b`, 'i'),
    new RegExp(`\\bfor\\s+(${count})\\s*(?:people|persons?|friends?|guests?|portions?|plates?)\\b`, 'i'),
    new RegExp(`(?:^|\\b(?:order|give me|get me|add|want|need|only|just|sirf|mujhe)\\s+)(?:x\\s*)?(-?${count})\\b(?!\\s*(?:wale|waale|wali|waali|wala|waala|vale|vala|₹|rs\\.?|inr|rupees?|rupaye|tak|ke\\s+(?:andar|neeche|niche)|se\\s+kam|budget|cap|limit|options?)\\b)`, 'i'),
    new RegExp(`\\b(?:qty|quantity)\\s*(?:[:=]|of|to)?\\s*(-?${count})\\b|\\bx\\s*(-?${count})\\b|\\b(${count})\\s*x\\b`, 'i'),
  ];
  const lineQuantity = new RegExp(`\\b(?:make|set|change)\\s+(?:the\\s+)?([\\p{L}][\\p{L}\\d -]+?)\\s+(?:to\\s+)?(${count})\\b`, 'iu').exec(queryText);
  if (lineQuantity && !/^(?:it|that|them|quantity|double|sure|the total|my budget)$/.test(lineQuantity[1])) {
    intent.action = 'set';
    intent.source = lineQuantity[1].trim();
    intent.quantity = getNumber(lineQuantity[2]);
    queryText = queryText.replace(lineQuantity[0], ' ');
  }
  // Strip Hindi imperative verb "do" ("mat do", "kar do", "bhej do") so it never parses as quantity = 2!
  const quantityQuery = queryText.replace(/\b(?:mat|kar|mangwa|manga|bhej|dila|dikha|bata|rakh|hata|chhod|de)\s+do\b/gi, ' ');
  for (const pattern of quantityPatterns) {
    if (intent.quantity !== undefined) break;
    const quantity = pattern.exec(quantityQuery.trim());
    if (!quantity) continue;
    intent.quantity = getNumber(quantity[1] ?? quantity[2] ?? quantity[3]);
    queryText = queryText.replace(quantity[0], ' ');
    break;
  }
  if (intent.action === 'set' && intent.quantity === undefined) {
    const english = new RegExp(`\\b(?:only|just)\\s+(${count})\\b`, 'i').exec(queryText);
    if (english) intent.quantity = getNumber(english[1]);
  }

  // Also support "chicken biryani for two" (small word/number <= 50 without people unit)
  if (intent.quantity === undefined) {
    const bareFor = new RegExp(`\\bfor\\s+(${count})\\b(?!\\s*(?:₹|rs\\b|inr\\b|rupees?|rupaye))`, 'i').exec(queryText);
    if (bareFor) {
      const value = getNumber(bareFor[1]);
      if (value !== undefined && value >= 1 && value <= 50) {
        intent.quantity = value;
        queryText = queryText.replace(bareFor[0], ' ');
      }
    }
  }
  const ids = queryText.match(/\bd\d{4}\b/gi) ?? [];
  if (new Set(ids).size > 1) intent.ambiguous = true;
  const id = ids[0];
  if (id) {
    intent.dishId = id.toUpperCase();
    queryText = queryText.replace(id, ' ');
  }
  for (const [pattern, cuisine] of cuisines) {
    if (pattern.test(queryText)) {
      intent.cuisine = cuisine;
      queryText = queryText.replace(pattern, ' ');
      break;
    }
  }

  // Remove contractions (i'm, what's, don't, etc.) and conversational Hindi/English fillers before extracting dish name
  if (intent.action === 'browse' && intent.cuisine === 'Desserts' && constraints.min_spice === undefined) {
    intent.resetPreferences = true;
  }
  const core = queryText
    .replace(/\b(?:i'm|i'd|i'll|i've|we're|it's|that's|what's|don't|doesn't|didn't|can't|won't|wouldn't|shouldn't|couldn't)\b/g, ' ')
    .replace(/\b(?:i would like|i'd like|i want|i need|can i get|could i get|can you get|can you|could you|please get|get me|give me|gimme|i am|in the mood for|kind of|sort of|whatever (?:they|you) recommend|you recommend|from (?:my|the) cart|to (?:my|the) cart|for (?:the )?(?:office|lunch|dinner|breakfast|brunch|snack|me|everyone)|(?:that )?arrives?|delivered|delivery|works for me|one of|(?:portions?|pieces?|servings?|plates?) of|as a|my friend eats [\p{L}]+|order kar do|order kardo|order karo|add kar do|add kardo|add karo|mangwa do|mangwa de|bhej do|dila do|khila do|khila de|bata do|bata de|dikha do|dikha de|kar do|kardo|karo|kar den?|bas total bata|total batao|total bata|confirm nahi karna|including everything|something else|same restaurant|last time|comfort food|mood swing|ho gaya|raha hai|rahi hai|khane ka man|ka man|leave|instead|forget|remove|chhodo|hatao|skip|drop|cancel)\b/gu, ' ')
    .replace(/\b(?:make (?:it|that|them)|change (?:it|that|quantity)|set (?:it|that|quantity)|make|just|only|order|add|want|need|get|please|show|list|browse|menu|find|me|my|i|we|am|is|are|was|were|be|been|have|has|had|do|does|did|will|would|could|should|what|which|who|when|where|how|on|in|at|from|of|to|for|with|about|but|yet|like|kind|mood|swing|fancy|feel|feeling|starving|hungry|craving|surprise|warm|hot|cold|crispy|crunchy|savory|savoury|tangy|tasty|yummy|delicious|nice|good|great|best|top|popular|better|cheaper|healthy|filling|heavy|quick|fast|fresh|comfort|cap|limit|was|then|now|also|too|very|really|super|extra|the|a|an|some|something|anything|everything|nothing|options?|recommend|suggestions?|suggest|cuisine|food|meal|lunch|dinner|breakfast|brunch|snack|restaurant|servings?|portions?|plates?|items?|today|that|this|these|those|available|keep|total|budget|under|below|within|not|no|yes|yep|yeah|ok|okay|actually|wait|sorry|bhai|yaar|bro|boss|mujhe|humein|chahiye|kuch|kuchh|achha|accha|acha|achhi|acchi|badiya|badhiya|mast|zabardast|shandar|khila|khilao|chalega|chlega|chalegi|nashta|nasta|khana|khaana|khane|man|mann|gaya|raha|rahi|ho|den|wala|waala|wale|waale|wali|waali|vale|vala|bhejo|dikhao|dikha|kya|hai|hain|hoon|mein|me|ke|ka|ki|ko|pe|se|par|lekin|magar|aur|ya|bata|batao|kar|de|bas|sirf|haan|nahi|nahin|nhi|nai|na|mat|ab|pehle|toh|hi|bhi|koi|pl[sz])\b/g, ' ')
    .replace(/[^\p{L}\p{M}\d&+]+/gu, ' ').trim().replace(/\s+/g, ' ');
  const dish = core.replace(/^(?:and|or|of|to|for|with|but|it|one|more)\s+|\s+(?:and|or|of|to|for|with|but|it|one|more)$/g, '').replace(/\s+\b(?:and|or)\b\s+/g, ' ').trim();
  const isNoisyHindiWithCuisine = Boolean(intent.cuisine && /[^\x00-\x7F]/.test(dish) && dish.split(/\s+/).length <= 12);
  if (dish && !isNoisyHindiWithCuisine && !/^(?:and|or|of|to|for|with|but|it|waqt|later|wait|hold on|one|two|three|more|m|s|t|re|ve|ll|d|kar|karo|do|de|den|hai|hoon|mein|me)$/.test(dish)) {
    intent.dish = foodKey(dish);
  }
  if (['order', 'set'].includes(intent.action) && intent.lessSpicy && !intent.dish && !intent.dishId && !intent.choiceIndex) intent.action = 'swap';
  if (intent.action === 'order' && !intent.dish && !intent.dishId && !intent.cuisine && !intent.restaurant && !intent.restaurantId && !intent.repeatRestaurant && Object.keys(constraints).length) {
    intent.action = /\b(?:something|anything|kuch|kuchh|food|meal|lunch|dinner|breakfast|order|get me|mangwa|khana|khila)\b/.test(text) ? 'order' : 'constraints';
  }
  if (intent.doNotOrder || (/[?]$/.test(normalized) && /\b(?:do you|is there|are there|what|how much)\b/.test(normalized))) {
    intent.action = 'browse';
  }
  if (/\b(?:wait|hold on|ruk jao)\b/.test(text) && /^(?:yes|haan|ha)\b/.test(normalized)) intent.ambiguous = true;
  // Only flag "and"/"or" as ambiguous when an ordering verb pairs two concrete dish nouns (e.g. "order dosa and idli"),
  // never on descriptive phrases like "crispy and savory" or "hot and spicy".
  if (intent.action === 'order' && /\b(?:order|add)\b/.test(text) && /\b(?:dosa|idli|vada|biryani|paneer|rice|noodles|paratha|dal|curry|soup|salad|khichdi|brownie|chikki|naan|roti|pav bhaji|chicken|mutton|egg)\b\s+(?:and|or)\s+\b(?:dosa|idli|vada|biryani|paneer|rice|noodles|paratha|dal|curry|soup|salad|khichdi|brownie|chikki|naan|roti|pav bhaji|chicken|mutton|egg)\b/i.test(text)) {
    intent.ambiguous = true;
  }
  if (/\b(?:multiple|different)\s+(?:dishes|items)\b/.test(text)) intent.ambiguous = true;
  return intent;
}
