export interface QuickAction {
  label: string;
  prompt?: string;
  saveAllergens?: string[];
  switchDiet?: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  openProfile?: boolean;
}

export interface PendingConflict {
  type: 'ALLERGY_CONFIRM' | 'DIET_CONFLICT' | 'BUDGET_CONFLICT' | 'UNRESOLVED_ALLERGY' | 'PRIORITY_CONFLICT' | 'AMBIGUOUS_CONFLICT' | 'RESTAURANT_CONFLICT';
  key: string;
  summary: string;
  allergensSnapshot?: string[];
}

export interface ContextDelta {
  t: number;
  ch: Record<string, unknown>;
  clr?: string[];
  shown?: string[];
  conflict?: string | null;
}

export interface SessionContextSummary {
  city: string;
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  profile_allergens: string[];
  session_allergens: string[];
  allergens_confirmed: boolean;
  profile_budget: number | null;
  session_budget: number | null;
  strict_budget: boolean;
  min_spice: number | null;
  max_spice: number | null;
  max_eta_minutes: number | null;
  rejected_count: number;
  pending_conflict: PendingConflict | null;
}

export interface ContextMemoryLike {
  approval?: unknown;
  choices?: unknown;
  focus?: string;
  pendingIntent?: unknown;
  pendingQuantity?: number;
  pendingRestrictions?: {
    diet?: string;
    budget?: number;
    strict_budget?: boolean;
    min_spice?: number;
    max_spice?: number;
    max_eta_minutes?: number;
    exclude_allergens?: string[];
  };
  sessionAllergens?: string[];
  allergensConfirmed?: boolean;
  unresolvedRestriction?: boolean;
  lastShown?: { id: string; name: string }[];
  rejectedDishes?: string[];
  pendingConflict?: PendingConflict;
  lastClarifiedKey?: string;
  clarifyCount?: number;
  lastAction?: string;
  recentTurns?: { u: string; a: string }[];
  contextDeltas?: ContextDelta[];
  turnCounter?: number;
  hinge?: boolean;
}

type ProfileLike = {
  city?: string;
  diet?: string;
  allergens?: string[];
  budget?: number | null;
};

const allergenLabels: Record<string, string> = {
  peanut: 'Peanut',
  tree_nut: 'Tree nut',
  dairy: 'Dairy',
  egg: 'Egg',
  gluten: 'Gluten',
  soy: 'Soy',
  shellfish: 'Shellfish',
};

export const labelAllergen = (id: string) => allergenLabels[id] ?? id.replaceAll('_', ' ');

export function appendContextDelta(memory: ContextMemoryLike, entry: Omit<ContextDelta, 't'>, maxDeltas = 5) {
  const nextTurn = (memory.turnCounter ?? 0) + 1;
  memory.turnCounter = nextTurn;
  const compact: ContextDelta = { t: nextTurn, ch: entry.ch };
  if (entry.clr?.length) compact.clr = [...new Set(entry.clr)];
  if (entry.shown?.length) compact.shown = entry.shown.slice(0, 3).map(s => s.slice(0, 32));
  if (entry.conflict) compact.conflict = entry.conflict;
  memory.contextDeltas = [...(memory.contextDeltas ?? []), compact].slice(-maxDeltas);
}

/**
 * When a user edits their Profile (e.g. raising budget ₹215 -> ₹500), invalidate stale
 * previews and choice refs, but preserve session-declared allergies, rejected dishes, and language.
 */
export function preserveMemoryOnProfileChange(memory?: ContextMemoryLike | null) {
  if (!memory) return;
  delete memory.approval;
  delete memory.choices;
  delete memory.focus;
  delete memory.pendingIntent;
  delete memory.pendingQuantity;
  delete memory.pendingConflict;
  delete memory.lastClarifiedKey;
  memory.clarifyCount = 0;
  // Clear single-meal budget/ETA ceiling when profile changes, keeping declared session allergies intact.
  if (memory.sessionAllergens?.length) {
    memory.pendingRestrictions = { exclude_allergens: [...new Set(memory.sessionAllergens)] };
  } else {
    delete memory.pendingRestrictions;
  }
  appendContextDelta(memory, { ch: { profile_updated: true }, clr: ['max_eta_minutes'] }, 5);
}

/**
 * Clarification rate-limiter: ask ONCE per unique high-severity conflict key.
 * Repeating the exact same conflict key skips nagging and falls through to safe options.
 */
export function shouldClarify(memory: ContextMemoryLike, key: string, maxPerKey = 1): boolean {
  if (memory.lastClarifiedKey === key) {
    return (memory.clarifyCount ?? 1) < maxPerKey;
  }
  memory.lastClarifiedKey = key;
  memory.clarifyCount = 1;
  return true;
}

export function resetClarification(memory: ContextMemoryLike) {
  delete memory.pendingConflict;
  delete memory.lastClarifiedKey;
  memory.clarifyCount = 0;
}

export function buildSessionSummary(memory: ContextMemoryLike, profile: ProfileLike): SessionContextSummary {
  const savedAllergens = Array.isArray(profile.allergens) ? [...new Set(profile.allergens)] : [];
  const sessionAllergens = [...new Set(memory.sessionAllergens ?? [])].filter(a => !savedAllergens.includes(a));
  const r = memory.pendingRestrictions ?? {};
  const diet = (r.diet ?? profile.diet ?? 'veg') as SessionContextSummary['diet'];
  return {
    city: profile.city ?? 'Bengaluru',
    diet,
    profile_allergens: savedAllergens,
    session_allergens: sessionAllergens,
    allergens_confirmed: sessionAllergens.length === 0 ? true : Boolean(memory.allergensConfirmed),
    profile_budget: typeof profile.budget === 'number' ? profile.budget : null,
    session_budget: typeof r.budget === 'number' ? r.budget : null,
    strict_budget: Boolean(r.strict_budget),
    min_spice: typeof r.min_spice === 'number' ? r.min_spice : null,
    max_spice: typeof r.max_spice === 'number' ? r.max_spice : null,
    max_eta_minutes: typeof r.max_eta_minutes === 'number' ? r.max_eta_minutes : null,
    rejected_count: memory.rejectedDishes?.length ?? 0,
    pending_conflict: memory.pendingConflict ?? null,
  };
}

export function formatAllergyConfirmation(allergens: string[], hinglish: boolean): { reply: string; summary: string } {
  const formatted = [...new Set(allergens)].sort().map(a => `No ${labelAllergen(a)}`).join(' · ');
  const summary = `Active exclusions: ${formatted}`;
  const reply = hinglish
    ? `Safety check — maine yeh exclusions active kar di hain:\n• ${formatted}\n\nKya in sabhi ko lock rakhein (session only), ya Profile mein permanently save kar doon?`
    : `Safety check — I’ve applied these exclusions immediately:\n• ${formatted}\n\nConfirm to keep them for this session, or save them to your Profile?`;
  return { reply, summary };
}

export function formatDietConflict(
  dietLabel: string,
  dishName: string,
  _itemType: string,
  budgetNote: string,
  altLine: string | null,
  hinglish: boolean,
  sameMessage: boolean,
): string {
  const budgetText = budgetNote ? (hinglish ? ` (${budgetNote.replace(/^ · Budget:\s*/, '').replace('≤ ', '')} tak)` : ` (${budgetNote.replace(/^ · Budget:\s*/, '')})`) : '';
  const lead = hinglish
    ? sameMessage
      ? `Aapne ${dietLabel} bataya tha — kya tab bhi main ${dishName} kar doon, ya ${dietLabel} options dekhne hain${budgetText}?`
      : `Aapka preference ${dietLabel} tha — kya tab bhi main ${dishName} kar doon, ya ${dietLabel} options dekhne hain${budgetText}?`
    : sameMessage
      ? `You mentioned ${dietLabel} — should I still go with ${dishName}, or show ${dietLabel} options${budgetText}?`
      : `Your preference is ${dietLabel} — should I still go with ${dishName}, or show ${dietLabel} options${budgetText}?`;
  if (!altLine) return lead;
  return hinglish
    ? `${lead}\n\nWaise ${dietLabel} mein ${altLine} mil raha hai.`
    : `${lead}\n\n${altLine} is a ${dietLabel} option.`;
}

const silenceJunk = /^(?:thank you(?: for watching)?[.!]*|thanks for watching[.!]*|you[.!]*|subtitles by.*|amara\.org.*|altyaz[ıi] m\.?k\.?|mbc.*|bye[.!]*|\.{1,3}|,+)$/i;

export function isWhisperHallucination(text: string, maxNoSpeechProb: number): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;
  if (/^altyaz[ıi] m\.?k\.?$/i.test(cleaned)) return true;
  if (maxNoSpeechProb > 0.35 && silenceJunk.test(cleaned)) return true;
  if (maxNoSpeechProb > 0.6) return true;
  return false;
}
