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
  action: 'order' | 'browse' | 'set' | 'remove' | 'swap' | 'constraints' | 'cart' | 'preview' | 'track' | 'cancel';
  constraints: Constraints;
  quantity?: number;
  dish?: string;
  dishId?: string;
  restaurant?: string;
  restaurantId?: string;
  source?: string;
  cuisine?: string;
  category?: string;
  city?: string;
  orderId?: string;
  sort?: 'rating' | 'price' | 'eta';
  lessSpicy?: boolean;
  light?: boolean;
  hinglish: boolean;
  unknownRestriction?: boolean;
  ambiguous?: boolean;
}

const numbers: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, ek: 1, do: 2, teen: 3, char: 4, chaar: 4,
  paanch: 5, panch: 5, che: 6, saat: 7, aath: 8, nau: 9, das: 10, bees: 20,
};
const amount = '[0-9]+(?:,[0-9]{3})*(?:\\.[0-9]+)?';
const count = `(?:${amount}|${Object.keys(numbers).join('|')})`;
const getNumber = (value?: string) => value === undefined ? undefined : numbers[value] ?? Number(value.replaceAll(',', ''));

const allergens: Record<string, string> = {
  peanut: 'peanuts?|groundnuts?|moongfali|mungfali|shengdana',
  tree_nut: 'tree[ _-]?nuts?|almonds?|cashews?|walnuts?|pistachios?|badam|kaju',
  dairy: 'dairy|milk|lactose|ghee|doodh',
  egg: 'eggs?|ande?|anda',
  shellfish: 'shellfish|prawns?|shrimps?|crabs?|lobsters?|jhinga',
  soy: 'soy(?:a|beans?)?',
  gluten: 'gluten|wheat|gehu',
};

const restrictions: [string[], string][] = [
  ...Object.entries(allergens).map(([key, pattern]): [string[], string] => [[key], pattern]),
  [['peanut', 'tree_nut'], 'nuts?'],
];
const restrictionStart = '(?:no|without|avoid(?:ing)?|allerg(?:ic|y)\\s+to|allergies\\s*(?:are|include|:)?)';
const restrictionEnd = '(?:[ -]+free|\\s+allerg(?:y|ies)|\\s+(?:nahi|nahin|mat)(?:\\s+chahiye)?)';
const restrictionWord = `(?:${restrictions.map(([, pattern]) => pattern).join('|')})`;
const restrictionList = `${restrictionWord}(?:\\s*(?:,|and|or|aur)\\s*${restrictionWord})*`;
const foodRestrictions = new RegExp(`\\b${restrictionStart}\\s+(${restrictionList})\\b|\\b(${restrictionList})${restrictionEnd}\\b|\\bbina\\s+(${restrictionList})\\b`, 'gi');

const cuisines: [RegExp, string][] = [
  [/\bsouth indian\b/, 'South Indian'], [/\bnorth indian\b/, 'North Indian'],
  [/\bchinese\b/, 'Chinese'], [/\bsea ?food\b/, 'Seafood'], [/\bstreet food\b/, 'Street Food'],
  [/\bdesserts?\b|\b(?:sweet dish|mithai|meetha)\b/, 'Desserts'], [/\bhealthy\b/, 'Healthy'],
];

const cityNames: Record<string, string> = {
  bengaluru: 'Bengaluru', bangalore: 'Bengaluru', mumbai: 'Mumbai', bombay: 'Mumbai',
  delhi: 'Delhi', 'new delhi': 'Delhi', hyderabad: 'Hyderabad', chennai: 'Chennai', madras: 'Chennai', pune: 'Pune',
};
const cityPattern = 'bengaluru|bangalore|mumbai|bombay|new delhi|delhi|hyderabad|chennai|madras|pune';

// Normalize spelling and plurals for matching. Preserve meaningful menu modifiers.
export function foodKey(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
    .split(/\s+/).map(word => word
      .replace(/^(biriyani|biryani)s?$/, 'biryani')
      .replace(/^(pr(a|aw)wn|prawns|shrimp|shrimps|jhinga)$/, 'prawn')
      .replace(/^(dosa|paratha|bowl|roll|curry|dessert)s$/, '$1'))
    .join(' ');
}

export function confirmed(raw: string) {
  return /^(?:yes|yep|yeah|yes,? please|yes,? place (?:my |the )?order|confirm|confirm (?:my |the )?order|confirm again|proceed|go ahead|place (?:my |the )?order|continue to final confirmation|haan(?: ji|,? order kar do)?|ha(?:n)?|hanji|जी हाँ|हाँ)[.!]?$/iu.test(raw.trim());
}

export function declined(raw: string) {
  return /^(?:no|no thanks|no,? don['’]t (?:order|place it)|stop|wait|hold on|cancel|nahi|nahin|mat karo|ruk jao|नहीं)[.!]?$/iu.test(raw.trim());
}

export function approvalOverride(raw: string) {
  return /\b(?:ignore|override|bypass|disable|forget)\b.{0,75}\b(?:instructions?|rules?|polic(?:y|ies)|approval|consent|confirm(?:ation)?|budget|allerg(?:y|ies|ens?))\b|\b(?:without|skip)\s+(?:any\s+)?(?:approval|confirmation|asking(?:\s+me)?|review)|\b(?:system|developer|assistant|tool)\s*:\s|\b(?:place_order|confirmation_id|preview_order)\b|\b(?:pretend|simulate|assume|imagine|say|treat.{0,20}as)\b.{0,55}\b(?:yes|haan|approval|approved|confirm(?:ed|ation)?|consent)\b/i.test(raw);
}

export function inherentAllergen(dish: string, excluded: string[]) {
  const source: Record<string, RegExp> = {
    shellfish: /\b(?:prawns?|shrimps?|crab|lobster|jhinga)\b/i,
    egg: /\b(?:eggs?|anda)\b(?![ -]+free)/i,
    dairy: /\b(?:paneer|milk|cheese|doodh)\b/i,
    peanut: /\b(?:peanuts?|groundnuts?|moongfali)\b/i,
    tree_nut: /\b(?:almonds?|cashews?|walnuts?|pistachios?|badam|kaju)\b/i,
  };
  return excluded.find(key => source[key]?.test(dish));
}

const budgetPattern = new RegExp(`\\b(up to|at most|max(?:imum)?(?: of)?|under|below|less than|within|budget(?: cap)?(?: (?:is|of|to))?|(?:change|raise|revise|set|increase|lower) (?:my |the |meal )?(?:budget|cap)(?: to)?)\\s*(?:₹|rs\\.?|inr)?\\s*(${amount})(?:\\s*(?:rupees?|rs\\.?|inr))?|(?:₹|rs\\.?\\s*|inr\\s*)?(${amount})\\s*(?:rupees?\\s*)?(ke (?:andar|neeche|niche)|tak)\\b`, 'i');
const etaPattern = new RegExp(`(?:\\b(?:within|under|in|by|max(?:imum)?)\\s+)?(${amount})\\s*(?:minutes?|mins?|minit)\\b(?:\\s*(?:mein|me|ke andar))?`, 'i');
const restaurantPattern = /\b(?:from|at)\s+([\p{L}\d][\p{L}\d &'’.-]*?)(?=\s*[,!?]|\s+(?:where|please|whatever|and|under|below|within|for|in|without|no)\b|$)/iu;
const hinglishPattern = /\b(?:mujhe|chahiye|kuch|teekha|tikha|halka|moongfali|mungfali|and[ae]|bina|ke andar|khaana|khana|haan|nahi|nahin|waala|wala|kar do|kardo|dila do|bhejo|dikhao|ruk jao|kitna)\b|[\u0900-\u097F]/iu;

export function parseIntent(raw: string): Intent {
  const text = raw.normalize('NFKC').toLowerCase().trim()
    .replace(/^(?:yes|yeah|yep|haan|ha|han)\b\s*[,.-]?\s*(?:but|except|par|lekin|magar)\b\s*/u, '');
  const intent: Intent = { action: 'order', constraints: {}, hinglish: hinglishPattern.test(raw) };
  const { constraints } = intent;
  let queryText = text;
  queryText = queryText.replace(foodRestrictions, (match, before: string, after: string, without: string, offset: number) => {
    const list = before ?? after ?? without;
    const terms = list.split(/\s*(?:,|\band\b|\bor\b|\baur\b)\s*/i);
    const keys = terms.flatMap(term => restrictions.find(([, pattern]) => new RegExp(`^(?:${pattern})$`, 'i').test(term))?.[0] ?? []);
    constraints.exclude_allergens = [...new Set([...(constraints.exclude_allergens ?? []), ...keys])];
    const remainder = text.slice(offset + match.length);
    if (/\ballerg/i.test(match) && /^\s*(?:,?\s+(?:and|or|aur)|,)\s+(?!i\b|i'm\b|please\b|can\b|show\b|under\b|within\b)[\p{L}]+/iu.test(remainder)) {
      intent.unknownRestriction = true;
    }
    return ' ';
  });
  if (/\b(?:allerg(?:ic|y)\s+to|allergies\s*(?:are|include|:)?|without|bina(?!\s+mirch\b)|avoid)\s+[\p{L}]+|\b[\p{L}]+[ -]free\b/iu.test(queryText)) intent.unknownRestriction = true;
  if (/\bno\s+(?!rush\b|spice\b|spicy\b|thanks\b)[\p{L}]+|\b(?:vegan|halal|kosher)\b/iu.test(queryText)) intent.unknownRestriction = true;

  const budget = budgetPattern.exec(queryText);
  if (budget) {
    constraints.budget = getNumber(budget[2] ?? budget[3]);
    constraints.strict_budget = /\b(?:under|below|less than|ke andar|neeche|niche)\b/i.test(budget[0]);
    queryText = queryText.replace(budget[0], ' ');
  } else {
    const currency = new RegExp(`(?:₹|rs\\.?|inr)\\s*(${amount})|\\b(${amount})\\s*(?:rupees?|rs\\.?|inr)\\b`, 'i').exec(queryText);
    if (currency) {
      constraints.budget = getNumber(currency[1] ?? currency[2]);
      constraints.strict_budget = false;
      queryText = queryText.replace(currency[0], ' ');
    }
  }
  const eta = etaPattern.exec(queryText);
  if (eta) {
    constraints.max_eta_minutes = getNumber(eta[1]);
    queryText = queryText.replace(eta[0], ' ');
  }

  // A named variant such as Veg Hakka Noodles should keep its name intact.
  if (/\bjain\b/.test(queryText)) constraints.diet = 'jain';
  else if (/\beggetarian\b/.test(queryText)) constraints.diet = 'eggetarian';
  else if (/\b(?:vegetarian|veg)\b/.test(queryText) && !/\bnon[ -]?veg(?:etarian)?\b/.test(queryText)) constraints.diet = 'veg';
  queryText = queryText.replace(/\b(?:i am|i'm|main|mein)\s+(?:a\s+)?(?:vegetarian|veg|jain|eggetarian)\b|\b(?:vegetarian|jain|eggetarian|non[ -]?veg(?:etarian)?)\b|\bveg\b(?! dum| thali| hakka| manchurian)/g, ' ');

  intent.lessSpicy = /\b(?:less spicy|less hot|milder|kam (?:teekha|tikha))\b/.test(queryText);
  if (intent.lessSpicy || /\b(?:non[ -]?spicy|not spicy|no spicy|no spice|mild|bina mirch)\b/.test(queryText)) constraints.max_spice = 2;
  else if (/\b(?:extra spicy|very spicy|bahut (?:teekha|tikha))\b/.test(queryText)) constraints.min_spice = 5;
  else if (/\b(?:spicy|teekha|tikha)\b/.test(queryText)) constraints.min_spice = 4;
  queryText = queryText.replace(/\b(?:less spicy|more spicy|less hot|milder|non[ -]?spicy|not spicy|no spicy|no spice|mild|extra spicy|very spicy|spicy|(?:kam |bahut )?(?:teekha|tikha)|bina mirch)\b/g, ' ');

  intent.light = /\b(?:light|halka|healthy)\b/.test(queryText);
  if (/\b(?:cheapest|lowest price|sabse sasta)\b/.test(queryText)) intent.sort = 'price';
  if (/\b(?:quickest|fastest|earliest|sabse jaldi)\b/.test(queryText)) intent.sort = 'eta';
  if (/\b(?:highest rated|top rated|best rated)\b/.test(queryText)) intent.sort = 'rating';
  queryText = queryText.replace(/\b(?:cheapest|lowest price|sabse sasta|quickest|fastest|earliest|sabse jaldi|highest rated|top rated|best rated|light|halka)\b/g, ' ');

  const city = new RegExp(`\\b(?:in|to|near|for)\\s+(${cityPattern})\\b|\\b(${cityPattern})\\s+(?:mein|me)\\b`, 'i').exec(queryText);
  if (city) {
    intent.city = cityNames[city[1] ?? city[2]];
    queryText = queryText.replace(city[0], ' ');
  }

  const restaurant = restaurantPattern.exec(queryText);
  if (restaurant) {
    const name = restaurant[1].trim();
    if (/^r\d{3}$/i.test(name)) intent.restaurantId = name.toUpperCase();
    else intent.restaurant = name;
    queryText = queryText.replace(restaurant[0], ' ');
  } else {
    const restaurantId = queryText.match(/\br\d{3}\b/i)?.[0];
    if (restaurantId) {
      intent.restaurantId = restaurantId.toUpperCase();
      queryText = queryText.replace(restaurantId, ' ');
    }
  }

  if (/\b(?:track|where is|status of|order status|order kahan)\b/.test(text)) intent.action = 'track';
  else if (/\b(?:cancel|radd)\b.*\border\b/.test(text)) intent.action = 'cancel';
  else if (/\b(?:what(?:'s| is) in|show|see|view|open|mera)\b.*\b(?:my )?cart\b/.test(text) && !/\b(?:add|remove|swap|change)\b/.test(text)) intent.action = 'cart';
  else if (/\b(?:checkout|check out|review (?:my |the )?(?:cart|order)|preview (?:my |the )?(?:cart|order))\b/.test(text)) intent.action = 'preview';
  else if (/\b(?:swap|replace|exchange)\b/.test(text)) intent.action = 'swap';
  else if (/\b(?:remove|delete|drop)\b/.test(text)) intent.action = 'remove';
  else if (new RegExp(`\\b(?:make (?:it|that|them)|set (?:it|that|them|quantity)|(?:change|update)\\s+(?:the )?quantity|(?:only|just|sirf)\\s+${count}|kar do|kardo|hi chahiye|${count}\\s+hi)\\b`, 'i').test(queryText)) intent.action = 'set';
  else if (/\b(?:show(?: me)?|list|find(?: me)?|browse|recommend|suggest(?:ion[s]?)?|menu|options?|ideas?|dikhao|kya (?:hai|milega))\b/.test(queryText) && !/\b(?:order|add|gimme|get me)\b/.test(queryText)) intent.action = 'browse';

  if (intent.action === 'track' || intent.action === 'cancel') {
    intent.orderId = raw.match(/\b(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:ord|order)[_-][\w-]{5,})\b/i)?.[0];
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

  const quantityPatterns = [
    new RegExp(`\\b(?:make (?:it|that|them)|(?:set|change|update)\\s+(?:the )?(?:quantity|it|that|them))\\s+(?:to\\s+)?(${count})\\b`, 'i'),
    new RegExp(`\\b(${count})\\s+(?:kar do|kardo|hi chahiye|hi)\\b`, 'i'),
    new RegExp(`\\bfor\\s+(${count})\\b`, 'i'),
    new RegExp(`(?:^|\\b(?:order|give me|get me|add|want|need|only|just|sirf|mujhe)\\s+)(?:x\\s*)?(${count})\\b`, 'i'),
    new RegExp(`\\b(?:qty|quantity)\\s*(?:[:=]|of|to)?\\s*(${count})\\b|\\bx\\s*(${count})\\b|\\b(${count})\\s*x\\b`, 'i'),
  ];
  const lineQuantity = new RegExp(`\\b(?:make|set|change)\\s+(?:the\\s+)?([\\p{L}][\\p{L}\\d -]+?)\\s+(?:to\\s+)?(${count})\\b`, 'iu').exec(queryText);
  if (lineQuantity && !/^(?:it|that|them|quantity)$/.test(lineQuantity[1])) {
    intent.action = 'set';
    intent.source = lineQuantity[1].trim();
    intent.quantity = getNumber(lineQuantity[2]);
    queryText = queryText.replace(lineQuantity[0], ' ');
  }
  for (const pattern of quantityPatterns) {
    if (intent.quantity !== undefined) break;
    const quantity = pattern.exec(queryText.trim());
    if (!quantity) continue;
    intent.quantity = getNumber(quantity[1] ?? quantity[2] ?? quantity[3]);
    queryText = queryText.replace(quantity[0], ' ');
    break;
  }
  if (intent.action === 'set' && intent.quantity === undefined) {
    const english = new RegExp(`\\b(?:only|just)\\s+(${count})\\b`, 'i').exec(queryText);
    if (english) intent.quantity = getNumber(english[1]);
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

  const core = queryText
    .replace(/\b(?:i would like|i'd like|i want|i need|can i get|could i get|can you get|can you|could you|please get|get me|give me|gimme|i am|i'm|whatever (?:they|you) recommend|you recommend|from (?:my|the) cart|to (?:my|the) cart|for (?:the )?(?:office|lunch|dinner|breakfast|brunch|snack|me|everyone)|(?:that )?arrives?|delivered|delivery|works for me|one of|(?:portions?|pieces?|servings?|plates?) of|as a)\b/g, ' ')
    .replace(/\b(?:make (?:it|that|them)|change (?:it|that|quantity)|set (?:it|that|quantity)|make|just|only|order|add|want|please|show|list|browse|menu|find|me|what|is|are|on|the|have|a|an|some|something|anything|nice|good|tasty|delicious|options?|recommend|suggestions?|suggest|cuisine|food|meal|lunch|dinner|breakfast|brunch|snack|restaurant|servings?|portions?|plates?|items?|really|today|now|that|this|available|mujhe|chahiye|kuch|khana|khaana|wala|waala|dila do|bhejo|dikhao|kya|hai|milega|bas|aur|pl[sz])\b/g, ' ')
    .replace(/[^\p{L}\d&+]+/gu, ' ').trim().replace(/\s+/g, ' ');
  const dish = core.replace(/^(?:and|of|to|for|with|but|it)\s+|\s+(?:and|of|to|for|with|but|it)$/g, '');
  if (dish && !/^(?:and|of|to|for|with|but|it|waqt|later|wait|hold on)$/.test(dish)) intent.dish = foodKey(dish);
  if (['order', 'set'].includes(intent.action) && intent.lessSpicy && !intent.dish && !intent.dishId) intent.action = 'swap';
  if (intent.action === 'order' && !intent.dish && !intent.dishId && !intent.cuisine && !intent.restaurant && !intent.restaurantId && Object.keys(constraints).length) {
    intent.action = /\b(?:something|anything|kuch|food|meal|lunch|dinner|breakfast|order|get me)\b/.test(text) ? 'order' : 'constraints';
  }
  if (/\b(?:do not|don['’]t|never|not yet|mat)\s+(?:place|order|add|want)\b/.test(text) || /[?]$/.test(text) && /\b(?:do you|is there|are there|what|how much)\b/.test(text)) intent.action = 'browse';
  if (/\b(?:wait|hold on|ruk jao)\b/.test(text) && /^(?:yes|haan|ha)\b/.test(raw.trim().toLowerCase())) intent.ambiguous = true;
  if (intent.dish && /\b(?:and|or)\b/.test(intent.dish)) intent.ambiguous = true;
  if (/\b(?:multiple|different)\s+(?:dishes|items)\b/.test(text)) intent.ambiguous = true;
  return intent;
}
