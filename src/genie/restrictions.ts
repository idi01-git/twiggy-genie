const allergens: [string[], string][] = [
  [['peanut'], 'peanuts?|ground[ -]?nuts?|moong[ -]?fali|mung[ -]?fali|sheng[ -]?dana|singdana|palli(?:lu)?|verusenaga|kadale[ -]?beeja|kadale[ -]?kayi|verkadalai|nilakadalai'],
  [['tree_nut'], 'tree[ _-]?nuts?|almonds?|cashews?|walnuts?|pistachios?|badam|kaju'],
  [['dairy'], 'dairy|milk|lactose|ghee|doodh|butter|cream|cheese|whey|casein'],
  [['egg'], 'eggs?|ande?|anda'],
  [['shellfish'], 'shellfish|prawns?|shrimps?|crabs?|lobsters?|jhinga'],
  [['soy'], 'soy(?:a|beans?)?'],
  [['gluten'], 'gluten|wheat|maida|atta|suji|sooji|rava|semolina|barley|rye|gehu'],
  [['peanut', 'tree_nut'], 'nuts?'],
];

const productSuffix = '(?:\\s+(?:products?|items?|dishes?|foods?|traces?|based\\s+(?:items?|foods?|dishes?)))?';
const label = `(?:${allergens.map(([, pattern]) => pattern).join('|')})${productSuffix}`;
const separator = '(?:,\\s*(?:(?:and|or|aur|ya|including|especially|like)\\s+)?|\\s+(?:and|or|aur|ya|including|especially|like)\\s+)';
const list = `${label}(?:\\s*${separator}${label})*`;

const relationSubject = '(?:(?:my|our)\\s+(?:daughter|son|wife|husband|partner|friend|mom|dad|mother|father|sister|brother|child|kid)\\s+)';
const starts = String.raw`(?:i(?:'m| am| might be| may be| could be)\s+|${relationSubject}(?:is\s+|might be\s+|may be\s+)?)?allerg(?:ic|y)\s+to|(?:my\s+|${relationSubject})?allergies\s*(?:are|include|:)\s*|(?:the\s+)?(?:doctor|doc|physician)\s+(?:told|asked|advised|said)\s+(?:me|us)\s+(?:to\s+)?avoid|(?:i\s+|we\s+|${relationSubject})?(?:(?:can(?:not|'t)|don't|do not|doesn't|does not|must not)\s+(?:eat|have|consume|tolerate|want|take|digest)|(?:react|respond)\s+(?:badly|poorly)\s+to|(?:am|is|are\s+)?(?:sensitive|intolerant)\s+to|break(?:s)?\s+out\s+(?:from|with|when\s+i\s+eat|after\s+eating)|(?:severe|bad|terrible|horrible)\s+reaction\s+to)(?:\s+(?:anything|something|foods?|dishes?|items?)\s+(?:containing|with|made\s+(?:of|with)))?|stay(?:ing)?\s+(?:away|clear)\s+from|keep(?:ing)?\s+(?:me|us)?\s*away\s+from|hate(?:s)?|if\s+it\s+(?:has|contains?)|(?:please\s+)?(?:strictly\s+)?(?:keep|leave)|(?:strictly\s+)?(?:no|without|avoid(?:ing)?|except|exclud(?:e|ing)|bina)`;
const ends = String.raw`(?:[ -]+free|\s+out(?:\s+of\s+(?:everything|my\s+(?:food|meal|order|cart)|all|it|this))?|\s+(?:se\s+|chi\s+|thi\s+)?(?:allerg(?:y|ies|ic)|reaction)(?:\s+(?:hai|hain|hoon|hu|hota\s+hai|hoti\s+hai|ache|aahe|che|chhe))?|\s+(?:are|is)\s+(?:a\s+)?(?:big\s+)?problem(?:s)?(?:\s+for\s+(?:me|us|${relationSubject.trim()}))?|\s+(?:are|is|aren't|isn't|not)\s+(?:not\s+)?safe(?:\s+for\s+(?:me|us|${relationSubject.trim()}))?|\s+(?:i(?:'ll| will)\s+be\s+in\s+trouble|\s+puts?\s+(?:me|us)\s+in\s+trouble)|\s+(?:odhadhu|othadhu|padadu|padadhu|agadu|agalla|bardasht\s+nahi(?:\s+hot[aei])?|sahan\s+nahi(?:\s+hot[aei])?)|\s+(?:makes?|cause[s]?)\s+(?:me|us|${relationSubject.trim()})\s+(?:sick|ill|unwell|feel\s+bad|swell(?:\s+up)?|itch(?:y)?|rash|vomit|throw\s+up|puke|bloated|gassy|dizzy|nauseous|break\s+out)|\s+gives?\s+(?:me|us|${relationSubject.trim()})\s+(?:hives|rashes?|itche?s?|swelling|stomach\s*(?:ache|pain|upset)|nausea|diarrh?ea|trouble|issues?|cramps?|gas|bloating|migraines?)|\s+(?:ruins?|upsets?|wrecks?|destroys?|messes?\s+up|hurts?)\s+(?:my|our)\s+(?:stomach|gut|tummy|digestion|day|health)|\s+(?:triggers?|causes?)\s+(?:my\s+|our\s+)?(?:hives|rashes?|swelling|allerg(?:y|ies)|an?\s+allergic\s+reaction|asthma|migraines?|stomach\s*(?:ache|pain))|\s+(?:do(?:es)?n't|do(?:es)?\s+not)\s+(?:agree\s+with|suit)\s+(?:me|us)|\s+hurt(?:s)?\s+(?:me|us|my\s+stomach)|\s+(?:(?:mujhe|humein)\s+)?(?:suit|pach(?:ta|ti|te))\s+(?:nahi|nahin)\s+(?:kart[aei]|hota|hoti|hote)|\s+(?:nahi|nahin|mat)(?:\s+(?:chahiye|kha\s+sakt[aei]|khata|khati|khate|chalt[aei]))?)`;
const foodRestrictions = new RegExp(
  `\\b(?:${starts})\\s*\\b(?<after>${list})\\b(?:\\s+(?:out(?:\\s+of\\s+(?:everything|my\\s+(?:food|meal|order|cart)|all|it|this))?|i(?:'ll| will)\\s+be\\s+in\\s+trouble))?` +
  `|\\b(?:(?:i have|i've got|${relationSubject}has) (?:an? )?(?:(?:possible|potential|severe|mild) )?)?(?<before>${list})${ends}\\b`,
  'giu',
);
const jainOnionGarlic = /\b(?:(?:no|without|avoid(?:ing)?|bina)\s+(?:pya?aj|pyaaz|onions?)(?:\s*(?:,|and|or|aur|ya)\s*(?:no\s+|without\s+)?(?:lehsun|lahsun|garlic))?|(?:no|without|avoid(?:ing)?|bina)\s+(?:lehsun|lahsun|garlic)(?:\s*(?:,|and|or|aur|ya)\s*(?:no\s+|without\s+)?(?:pya?aj|pyaaz|onions?))?)\b(?:\s+ka\s+khana|\s+please)?/giu;
const neutralAllergy = new RegExp(
  String.raw`\b(?:(?:i(?:'m| am)\s+)?not\s+allergic\s+to|(?:i\s+(?:have|got)\s+)?no\s+allerg(?:y|ies)(?:\s+to)?)(?:\s+(?:${list}|[\p{L}]+))?\b|\b(?:${list})\s+(?:do(?:es)?n't|do(?:es)? not)\s+make\s+me\s+sick\b|\b(?:i )?(?:don't|do not)\s+react\s+badly\s+to\s+(?:${list}|[\p{L}]+)\b`,
  'giu',
);
const safeCorrection = /\b(?:no,?\s*wait|wait,?\s*no|no,?\s*actually|no,?\s*i\s+mean(?:t)?|no\s+sorry)\b/giu;
const safeAfterNo = '(?:rush|spice|spicy|thanks?|thank you|problem|worries|worry|need|issue|onion|onions|garlic|pyaaz|pyaj|lehsun|lahsun|paneer tikka|cheese\\b|wait\\b|actually\\b|sorry\\b|\\d)';
const medicalConditions: [string[], RegExp][] = [
  [['gluten'], /\b(?:i(?:'m| am| have| got)\s+|with\s+)?(?:celiac|coeliac)(?:\s+disease)?\b|\bgluten[ -]intoleran(?:t|ce)\b/giu],
  [['dairy'], /\b(?:i(?:'m| am| have| got)\s+)?(?:lactose|milk|dairy)[ -]intoleran(?:t|ce)\b/giu],
  [['peanut'], /\b(?:mane\s+)?sing\s+thi\s+allerg(?:y|ies)(?:\s+(?:che|chhe))?\b/giu],
  [['peanut', 'tree_nut'], /\b(?:amar\s+)?(?:china[ -]?)?badam\s+e\s+allerg(?:y|ies)(?:\s+ache)?\b/giu],
];
const remainingSignal = new RegExp(
  String.raw`\b(?:allerg(?:ic|y|ies|ens?)|intoleran(?:t|ce)|sensitive\s+to|celiac|coeliac|anaphylax\w*|epipen|without|bina(?!\s+mirch\b)|avoid(?:ing)?|exclude|hives|swell(?:s|ing)?\s+up|bardasht\s+nahi|odhadhu|othadhu|padadu|padadhu|agalla|stay\s+away\s+from|palli|verusenaga|kadale[ -]?beeja|kadale[ -]?kayi|maida|atta|sooji|suji)\b|\b(?!(?:sugar|gluten|peanut|dairy|nut|egg|soy|lactose|wheat|oil|fat|guilt|hassle|delivery|contact)-free)[\p{L}]+[ -]free\b|\b(?:no)\s+(?!${safeAfterNo}\b)[\p{L}]+|\b(?:vegan|halal|kosher)\b|\b(?:can(?:not|'t)|don't|do not|must not)\s+(?:eat|have|consume|tolerate)\b|\b(?:react|respond)\s+(?:badly|poorly)\b|\bmakes?\s+(?:me|us)\s+(?:sick|ill|unwell|swell|itch|vomit|break\s+out)\b|\b(?:ruins?|upsets?|wrecks?)\s+(?:my|our)\s+(?:stomach|gut|tummy)\b|\bsuit\s+(?:nahi|nahin)\b|\b(?:are|is)\s+a\s+problem\s+for\s+me\b`,
  'iu',
);
const restrictionContext = /\b(?:allerg(?:ic|y|ies)|avoid|no|without|bina|can't|cannot|intoleran(?:t|ce)|react|sensitive|exclude|keep|leave)\b/i;

export function extractRestrictions(text: string, dishExcludeAllowed = false) {
  const exclusions = new Set<string>();
  let unknown = false;
  let jainHint = false;
  let normalized = text
    .replace(neutralAllergy, ' ')
    .replace(jainOnionGarlic, () => {
      jainHint = true;
      return ' ';
    });
  for (const [mapped, pattern] of medicalConditions) {
    normalized = normalized.replace(pattern, () => {
      for (const allergen of mapped) exclusions.add(allergen);
      return ' ';
    });
  }
  let remaining = normalized.replace(foodRestrictions, (match, after: string, before: string, offset: number) => {
    const rawList = after ?? before;
    for (const term of rawList.split(new RegExp(separator, 'i'))) {
      const cleaned = term.replace(new RegExp(`${productSuffix}$`, 'i'), '').trim();
      const matched = allergens.find(([, pattern]) => new RegExp(`^(?:${pattern})$`, 'i').test(cleaned));
      for (const allergen of matched?.[0] ?? []) exclusions.add(allergen);
    }
    const remainder = normalized.slice(offset + match.length);
    const nextClause = /^(?:\s*,\s*(?:(?:and|or|aur|ya)\s+)?|\s+(?:and|or|aur|ya)\s+)(?!(?:i\b|i'm\b|we\b|main\b|please\b|can\b|could\b|show\b|order\b|add\b|under\b|below\b|within\b|without\b|no\b|avoid\b|vegetarian\b|veg\b|jain\b|eggetarian\b|not\b|kuch\b|mujhe\b|spicy\b|mild\b|teekha\b|bina\b|buy\b|by\b|budget\b|my\b|today\b|tonight\b|now\b|for\b|in\b|from\b|at\b|make\b|get\b|give\b|haan\b|nahi\b|bas\b|aur\b|30\b|\d))[\p{L}]/iu;
    if (after && nextClause.test(remainder) && !dishExcludeAllowed) unknown = true;
    else if (after && nextClause.test(remainder) && !/^\s*(?:not|no)\s+/i.test(remainder)) {
      if (!/^\s*,\s*(?:but|par|lekin)\b/i.test(remainder)) unknown = true;
    }
    const preceding = normalized.slice(0, offset);
    if (before && /(?:,\s*(?:(?:and|or|aur|ya)\s+)?|\s+(?:and|or|aur|ya)\s+)$/.test(preceding)
      && restrictionContext.test(preceding.slice(-40))) {
      unknown = true;
    }
    return ' ';
  });
  remaining = remaining
    .replace(/\b(?:i(?:'m| am)?\s+)?(?:not allergic|no allergies)\b|\b(?:i meant|i mean|mera matlab)\b(?=\s*$)|\b(?:at all|even in traces|today|tonight|everything)\b/g, ' ')
    .replace(/\b(?:no\s+(?:thanks?|thank you|rush|spice|spicy|problem|worries|worry))\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const cleanedForCheck = remaining
    .replace(safeCorrection, ' ')
    .replace(/\b(?:but|par|lekin)\s+not\s+[\p{L}\d ]+/giu, ' ')
    .replace(/\bremove\s+everything\s+except\s+(?:the\s+)?[\p{L}\d ]+/giu, ' ')
    .replace(/\bkeep\s+(?:the\s+)?total\b/giu, ' ')
    .replace(/\b(?:everything\s+except|nothing\s+else)\b/giu, ' ');
  return {
    remaining,
    exclusions: [...exclusions],
    unknown: unknown || remainingSignal.test(cleanedForCheck),
    jainHint,
  };
}
