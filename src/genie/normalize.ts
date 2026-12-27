// Keep common Hindi ordering phrases in the same parser as their Romanized forms.
const hindiTerms: Record<string, string> = {
  'कर दीजिए': 'kar do', 'कर दो': 'kar do', 'करो': 'karo', 'कर': 'kar',
  'मंगवा दो': 'mangwa do', 'मंगवा दे': 'mangwa de', 'मंगा दो': 'mangwa do', 'मंगा दे': 'mangwa de',
  'भेज दो': 'bhej do', 'दिखा दो': 'dikhao', 'दिखाओ': 'dikhao', 'दिखाइए': 'dikhao',
  'हटा दो': 'remove', 'हटाओ': 'remove', 'बताओ': 'batao', 'बता': 'bata',
  'छोड़ो': 'chhodo', 'छोडो': 'chhodo', 'छोड़ दो': 'chhodo', 'छोड़': 'chhodo',
  'मूड': 'mood', 'मूट': 'mood', 'स्विंग': 'swing', 'खाने': 'khane',
  'ऑर्डर': 'order', 'मुझे': 'mujhe', 'हमें': 'humein', 'चाहिए': 'chahiye',
  'कुछ': 'kuch', 'तीखा': 'teekha', 'हल्का': 'halka', 'कम': 'kam', 'ज्यादा': 'zyada', 'ज़्यादा': 'zyada',
  'तीस': 'tees', 'पंद्रह': 'pandrah', 'पन्द्रह': 'pandrah',
  'बीस': 'bees', 'पच्चीस': 'pachis', 'पैंतीस': 'paintis', 'चालीस': 'chalis', 'पचास': 'pachas',
  'एक और': 'ek aur', 'एक': 'ek', 'दो बार': 'do baar', 'एक बार': 'ek baar',
  'दो': 'do', 'तीन': 'teen', 'चार': 'chaar', 'पाँच': 'paanch', 'पांच': 'paanch', 'दस': 'das',
  'रुपये': 'rupees', 'रुपए': 'rupees', 'रुपया': 'rupees', 'सौ': 'sau', 'हज़ार': 'hazaar', 'हजार': 'hazaar',
  'ढाई': 'dhai', 'डेढ़': 'dedh', 'डेढ़': 'dedh', 'आधा': 'aadha', 'आधे': 'aadhe', 'पौना': 'pauna', 'पौने': 'paune', 'सवा': 'sawa',
  'मिनट': 'minute', 'घंटे': 'ghante', 'घंटा': 'ghanta', 'घण्टे': 'ghante', 'बजे': 'baje', 'पहले': 'pehle',
  'के अंदर': 'ke andar', 'के नीचे': 'ke neeche', 'से कम': 'se kam', 'तक': 'tak', 'से': 'se', 'में': 'mein',
  'और': 'aur', 'या': 'ya', 'लेकिन': 'lekin', 'पर': 'par', 'मगर': 'magar', 'बस': 'bas', 'सिर्फ': 'sirf',
  'मैं': 'main', 'हूँ': 'hoon', 'हूं': 'hoon', 'है': 'hai', 'हैं': 'hain',
  'हाँ': 'haan', 'हां': 'haan', 'नहीं': 'nahi', 'नही': 'nahi', 'मत': 'mat', 'अगर': 'agar',
  'बिना': 'bina', 'मिर्च': 'mirch', 'प्याज': 'pyaaz', 'प्याज़': 'pyaaz', 'लहसुन': 'lehsun',
  'मूंगफली': 'moongfali', 'मूँगफली': 'moongfali', 'काजू': 'kaju', 'बादाम': 'badam',
  'एलर्जी': 'allergy', 'अलर्जिक': 'allergic', 'एलर्जिक': 'allergic', 'हल्का सा': 'halka sa', 'थोड़ा': 'thoda', 'दे': 'de', 'दूध': 'doodh', 'अंडा': 'anda', 'अंडे': 'ande', 'मेवे': 'nuts',
  'खाना': 'khana', 'कुल': 'total', 'बजट': 'budget', 'सस्ता': 'sasta', 'जल्दी': 'jaldi',
  'शाकाहारी': 'vegetarian', 'वेज': 'veg', 'जैन': 'jain', 'पनीर': 'paneer', 'बिरयानी': 'biryani',
  'दोसा': 'dosa', 'इडली': 'idli', 'पराठा': 'paratha', 'चिकन': 'chicken', 'दाल': 'dal',
  'चावल': 'chawal', 'रोटी': 'roti', 'नान': 'naan', 'सूप': 'soup', 'मीठा': 'meetha', 'मिठाई': 'mithai',
  'कार्ट': 'cart', 'मेरा': 'mera', 'मेरे': 'mera', 'मेरी': 'meri', 'क्या': 'kya', 'भाई': 'bhai',
  'कन्फर्म': 'confirm', 'रद्द': 'cancel', 'दूसरा': 'dusra', 'पहला': 'pehla', 'तीसरा': 'teesra',
};

const hindiPattern = new RegExp(`(?<![\\p{L}\\p{M}])(?:${Object.keys(hindiTerms).sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{M}])`, 'gu');

export function normalizeMessage(raw: string) {
  return raw.normalize('NFKC').toLowerCase()
    .replace(/[\u2018\u2019\u02BC\u2032`]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/🥜/gu, ' peanut ')
    .replace(/🌰/gu, ' tree nut ')
    .replace(/[🥛🧈🧀]/gu, ' dairy ')
    .replace(/🥚/gu, ' egg ')
    .replace(/[🦐🦞🦀]/gu, ' shellfish ')
    .replace(/🌾/gu, ' gluten ')
    .replace(/[\u0966-\u096F]/g, digit => String(digit.charCodeAt(0) - 0x966))
    .replace(hindiPattern, word => hindiTerms[word])
    .replace(/।/g, '.')
    .replace(/\bkuchh+\b|\bkuchch\b/g, 'kuch')
    .replace(/\b(?:teekhaa+|tikhaa+|thikha)\b/g, 'teekha')
    .replace(/\b(?:moongphali|mungphali)\b/g, 'moongfali')
    .replace(/\bandhar\b/g, 'andar')
    .replace(/\b(?:rupiye|rupe)\b/g, 'rupees')
    .replace(/\bbhejdo\b/g, 'bhej do')
    .replace(/\bdikhado\b/g, 'dikhao')
    .replace(/\bmangwado\b/g, 'mangwa do')
    .replace(/\b([d])\s*[- ]?\s*(\d{4})\b/gi, '$1$2')
    .replace(/\b([r])\s*[- ]?\s*(\d{3})\b/gi, '$1$2')
    .replace(/\u20B9\s+/g, '₹')
    .replace(/\s+/g, ' ').trim();
}

const units: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, a: 1, an: 1,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, che: 6, chhe: 6, saat: 7, aath: 8, nau: 9,
  dus: 10, das: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17,
  atharah: 18, unnis: 19, bees: 20, bis: 20, pachis: 25, pachchis: 25, tees: 30, tis: 30,
  paintis: 35, chalis: 40, paintalis: 45, pachas: 50, saath: 60,
  dhai: 2.5, dhaai: 2.5, dedh: 1.5, derh: 1.5,
  aadha: 0.5, aadhe: 0.5, adha: 0.5, pauna: 0.75, paune: 0.75, sawa: 1.25, sava: 1.25,
};

const scales: Record<string, number> = { hundred: 100, sau: 100, so: 100, thousand: 1000, hazar: 1000, hazaar: 1000 };
const digitAmount = '[0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]+)?';
const wordNumber = `(?:${Object.keys(units).filter(word => !['a', 'an'].includes(word)).sort((a, b) => b.length - a.length).join('|')})`;
const tens = '(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)';
const englishUnit = '(?:one|two|three|four|five|six|seven|eight|nine)';
const small = `(?:${tens}(?:[ -]${englishUnit})?|${wordNumber})`;
const fractionSmall = `(?:(?:paune|sawa) ${small}|${small})`;
const hundredPart = `(?:(?:${digitAmount}|${fractionSmall}|an?) )?(?:hundred|sau|so)(?: (?:and )?${small})?`;
const thousandPart = `(?:(?:${digitAmount}|${fractionSmall}|an?) )?(?:thousand|hazar|hazaar)(?: (?:and )?(?:${hundredPart}|${small}))?`;
const colloquialHundred = `(?:${englishUnit}) (?:${tens}(?:[ -]${englishUnit})?|oh ${englishUnit})`;
const numericAmount = `(?:${digitAmount}k?|${thousandPart}|${hundredPart}|${colloquialHundred}|${fractionSmall})`;

export function wordsToNumber(value: string, colloquial = false): number {
  const cleaned = value.trim().toLowerCase();
  if (/^\d/.test(cleaned) && !cleaned.includes(' ')) {
    return Number(cleaned.replace(/[,k]/g, '')) * (cleaned.endsWith('k') ? 1000 : 1);
  }
  const words = cleaned.split(/[ -]+/).filter(word => word && word !== 'and');
  let total = 0;
  let segment = 0;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word === 'paune' && index + 1 < words.length && units[words[index + 1]] && !scales[words[index + 1]]) {
      segment += Math.max(0, units[words[index + 1]] - 0.25);
      index++;
    } else if (word === 'sawa' && index + 1 < words.length && units[words[index + 1]] && !scales[words[index + 1]]) {
      segment += units[words[index + 1]] + 0.25;
      index++;
    } else if (scales[word]) {
      segment = (segment || 1) * scales[word];
      if (scales[word] === 1000) {
        total += segment;
        segment = 0;
      }
    } else if (colloquial && index === 1 && segment > 0 && segment < 10 && (word === 'oh' || units[word] >= 20)) {
      segment = segment * 100 + (word === 'oh' ? 0 : units[word] ?? 0);
    } else if (word === 'oh') {
      continue;
    } else {
      segment += units[word] ?? Number(word.replaceAll(',', ''));
    }
  }
  return Math.round((total + segment) * 100) / 100;
}

const currency = '(?:₹|\\brs\\.?|\\binr\\b)';
const currencyWord = '(?:rupees?|rupaye|rupay|rs\\.?|inr)';
const inclusiveTail = '(?:\\s+including (?:everything|all|taxes|delivery|fees|charges))?';
const capPrefix = '(?:no more than|not more than|up to|at most|max(?:imum)?(?: of)?|under|below|less than|within|budget(?: cap)?(?: (?:is|was|of|to|hai))?|cap(?: (?:is|was|of|to|hai))?|limit(?: (?:is|was|of|to|hai))?|keep (?:the |my )?(?:total |bill |order )?(?:under|below|less than|within|at most|up to)|(?:change|raise|revise|set|increase|lower) (?:my |the |meal )?(?:budget|cap|limit)(?: to)?|i said)';
const hindiCap = '(?:ke (?:andar|neeche|niche)|se (?:kam|zyada nahi)|tak|wale|waale|wali|waali|wala|waala|vale|vala)';
const amountBoundary = '(?![\\p{L}\\d]|[.,]\\d|\\s*(?:[-–—]|to|se)\\s*\\d|\\s*(?:minutes?|mins?|minit|hours?|hrs?|ghant[ae]|people|persons?|friends?|guests?|portions?|plates?|servings?)\\b)';
const forPriceAmount = '(?:[5-9]\\d|\\d{3,}(?:,\\d{2,3})*)';
const budgetPattern = new RegExp(
  `\\b(?<prefix>${capPrefix})\\s*(?:${currency}\\s*)?(?<prefixed>${numericAmount})${amountBoundary}(?:\\s+${currencyWord}\\b)?${inclusiveTail}` +
  `|(?:${currency}\\s*|\\b)(?<postfixed>${numericAmount})${amountBoundary}(?:\\s+${currencyWord}\\b)?\\s+(?<suffix>${hindiCap})\\b` +
  `|\\b(?<budgetTagged>${numericAmount})${amountBoundary}\\s+(?:budget|cap|limit)\\b` +
  `|\\bfor\\s+(?:${currency}\\s*)?(?<forPrice>${forPriceAmount})${amountBoundary}(?:\\s+${currencyWord}\\b)?` +
  `|${currency}\\s*(?<withSymbol>${numericAmount})${amountBoundary}${inclusiveTail}` +
  `|\\b(?<withUnit>${numericAmount})\\s+${currencyWord}\\b${inclusiveTail}`,
  'giu',
);
const rejectedBudgetTail = new RegExp(`^\\s*,?\\s*(?:not|nahi|instead of)\\s*(?:${currency}\\s*)?${numericAmount}${amountBoundary}(?:\\s+${currencyWord}\\b)?`, 'iu');
const correctionBudgetTail = new RegExp(`^\\s*,?\\s*(?:no,?\\s*wait|wait,?\\s*no|no,?\\s*actually|actually|sorry,?\\s*i\\s+mean(?:t)?|nahi,?\\s*ruko)\\s*(?:under|below|up to|at most|max(?:imum)?|to)?\\s*(?:${currency}\\s*)?(?<corrected>${numericAmount})${amountBoundary}(?:\\s+${currencyWord}\\b)?`, 'iu');
const contrastBeforeBudget = /\b(?:par|lekin|magar|but|actually|instead|ab|now|change|raise|revise|switch|increase|make it)\b/i;

export function findBudget(text: string) {
  const all = [...text.matchAll(budgetPattern)];
  if (!all.length) return undefined;
  let chosen = all[0];
  let matchedSpans: string[] = [chosen[0]];
  // When user states an earlier cap and then pivots ("cap 215 hai par 500 wale options dikhao"),
  // prefer the newer budget after the contrast marker while preserving "I said ₹300, not ₹3,000".
  for (let i = 1; i < all.length; i++) {
    const prev = all[i - 1];
    const curr = all[i];
    const prevEnd = (prev.index ?? 0) + prev[0].length;
    const between = text.slice(prevEnd, curr.index ?? prevEnd);
    if (rejectedBudgetTail.test(between + curr[0])) continue;
    const currRaw = curr.groups?.prefixed ?? curr.groups?.postfixed ?? curr.groups?.budgetTagged ?? curr.groups?.forPrice ?? curr.groups?.withSymbol ?? curr.groups?.withUnit ?? '';
    const prevRaw = prev.groups?.prefixed ?? prev.groups?.postfixed ?? prev.groups?.budgetTagged ?? prev.groups?.forPrice ?? prev.groups?.withSymbol ?? prev.groups?.withUnit ?? '';
    if (contrastBeforeBudget.test(between) || (/\b(?:cap|was|pehle|earlier)\b/i.test(prev[0]) && currRaw !== prevRaw)) {
      chosen = curr;
      matchedSpans.push(curr[0]);
    }
  }
  const match = chosen;
  if (!match.groups) return undefined;
  const { prefix, suffix, prefixed, postfixed, budgetTagged, forPrice, withSymbol, withUnit } = match.groups;
  const rawMatch = match[0];
  const rest = text.slice((match.index ?? 0) + rawMatch.length);
  const corrected = correctionBudgetTail.exec(rest);
  if (corrected?.groups?.corrected) {
    const amount = wordsToNumber(corrected.groups.corrected, true);
    if (Number.isFinite(amount)) {
      const strict = /\b(?:under|below|less than)\b/i.test(corrected[0]) ? true
        : /\b(?:up to|at most|max)\b/i.test(corrected[0]) ? false
          : /^(?:under|below|less than|keep (?:the |my )?(?:total |bill |order )?(?:under|below|less than)|ke (?:andar|neeche|niche)|se kam)$/.test(prefix ?? suffix ?? '');
      return { match: rawMatch + corrected[0], matches: [...matchedSpans, rawMatch + corrected[0]], amount, strict, includingEverything: false };
    }
  }
  const rejected = rejectedBudgetTail.exec(rest);
  const amount = wordsToNumber(prefixed ?? postfixed ?? budgetTagged ?? forPrice ?? withSymbol ?? withUnit, true);
  if (!Number.isFinite(amount)) return undefined;
  const strict = /^(?:under|below|less than|keep (?:the |my )?(?:total |bill |order )?(?:under|below|less than)|ke (?:andar|neeche|niche)|se kam)$/.test(prefix ?? suffix ?? '');
  return {
    match: rejected ? rawMatch + rejected[0] : rawMatch,
    matches: rejected ? [...matchedSpans, rawMatch + rejected[0]] : matchedSpans,
    amount,
    strict,
    includingEverything: /including (?:everything|all|taxes|delivery|fees|charges)/i.test(rawMatch),
  };
}

const durationNumber = `(?:${digitAmount}|${small})`;
const hourFraction = '(?:(?:a )?quarter(?: of)?(?: an?)?|half(?: an?)?|three quarters(?: of)?(?: an?)?|an?)';
const durationPrefix = '(?:no more than|not more than|not later than|less than|at most|up to|under|within|in|by|max(?:imum)?(?: of)?)';
const durationRange = `(?:between )?(?:${durationNumber})\\s*(?:-|to|and|se)\\s*`;
const minuteUnit = '(?:minutes?|mins?|minit)';
const hourUnit = '(?:hours?|hrs?|ghant[ae])';
const durationSuffix = '(?:mein|me|ke andar|se kam|tak)';
const durationPattern = new RegExp(`\\b(?:(?<prefix>${durationPrefix})\\s+)?(?:${durationRange})?(?:(?<minutes>${durationNumber})\\s*${minuteUnit}|(?<hours>${hourFraction}|${durationNumber})\\s*${hourUnit})\\b(?:\\s+(?<suffix>${durationSuffix})\\b)?`, 'iu');
const clockDeadline = /\b(?:(?:before|by|until|till|arrives?\s+before|arrives?\s+by)\s+(?:my\s+[\p{L} ]{1,30}\s+(?:at|starts?\s+at)\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|\b(?:noon|midnight|tonight|tomorrow)\b)|(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)|(?:\d{1,2}|ek|do|teen|chaar|paanch|che|saat|aath|nau|das)\s+baje(?:\s+(?:se\s+)?(?:pehle|tak))?)\b/iu;

export function findDeadline(text: string) {
  const matches = durationPattern.exec(text);
  if (!matches?.groups) {
    const clock = clockDeadline.exec(text);
    return { unsupported: Boolean(clock), clockMatch: clock?.[0] };
  }
  const { minutes, hours, prefix, suffix } = matches.groups;
  const duration = minutes ? wordsToNumber(minutes) :
    60 * (/^three quarters/.test(hours) ? 0.75 : /quarter/.test(hours) ? 0.25 : /^half/.test(hours) ? 0.5 : wordsToNumber(hours));
  // Strict ETA (< N) only for explicit "under", "less than", "se kam".
  // Natural "within 20 minutes" and "bees minute ke andar" mean <= 20 min.
  const strict = /^(?:under|less than|se kam)$/.test(prefix ?? suffix ?? '');
  const remaining = text.replace(matches[0], ' ');
  const clock = clockDeadline.exec(remaining);
  return {
    match: matches[0],
    minutes: strict ? Math.ceil(duration) - 1 : Math.floor(duration),
    unsupported: Boolean(clock),
    clockMatch: clock?.[0],
  };
}
