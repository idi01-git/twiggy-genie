import { Check, ChevronDown, Clock3, Leaf, Plus, ShieldCheck, Star } from 'lucide-react';
import { allergenName, rupees, type Dish, type Reply, type Trace } from './api.js';

const outcomes: Record<string, string> = {
  ALLERGEN_CONFLICT: 'Allergen exclusion enforced', ALLERGEN_UNKNOWN: 'Allergen information incomplete',
  BUDGET_EXCEEDED: 'Budget limit enforced', DIET_CONFLICT: 'Diet requirement enforced',
  ETA_EXCEEDED: 'Delivery time limit enforced', WRONG_CITY: 'Delivery city checked',
  CLOSED: 'Restaurant availability checked', NO_MATCH: 'No matching dish found',
  UNKNOWN_RESTRICTION: 'Restriction needs clarification', APPROVAL_REQUIRED: 'Approval required',
  STALE_CONFIRMATION: 'Checkout review needs refreshing', SPICE_CONFLICT: 'Spice limit enforced',
  NO_USUAL: 'No eligible usual found', RESTAURANT_CONFLICT: 'Cart restaurant checked',
};

function searchChecks(trace: Trace[]) {
  const search = trace.findLast(call => ['search_restaurants', 'get_menu'].includes(call.name)
    && call.result?.ok && Number(call.result.match_count) > 0);
  const input = search?.input;
  if (!input) return [];
  const labels: string[] = [];
  const budget = typeof input.max_price === 'number' ? input.max_price : input.budget;
  if (typeof budget === 'number') labels.push(`${rupees(budget)} item subtotal cap`);
  if (typeof input.max_eta_minutes === 'number') labels.push(`Within ${input.max_eta_minutes} min`);
  if (input.diet === 'jain') labels.push('Jain');
  else if (input.diet === 'veg' || input.veg_only === true) labels.push('Vegetarian');
  else if (input.diet === 'eggetarian') labels.push('Eggetarian');
  if (Array.isArray(input.exclude_allergens)) {
    const exclusions = input.exclude_allergens.filter(value => typeof value === 'string');
    if (exclusions.length) labels.push(`Excludes listed ${exclusions.map(allergenName).join(', ')}`);
  }
  if (typeof input.min_spice === 'number') labels.push(`Spice at least ${input.min_spice}/5`);
  if (typeof input.max_spice === 'number') labels.push(`Spice at most ${input.max_spice}/5`);
  return labels;
}

export function VerifiedChecks({ result }: { result: Reply }) {
  const trace = result.trace ?? [];
  const outcome = result.reason && outcomes[result.reason];
  const filters = result.suggestions?.length ? searchChecks(trace) : [];
  const checkout = result.preview && trace.some(call => call.name === 'preview_order' && call.result?.ok);
  const labels = [outcome, ...filters, ...(checkout ? ['Cart total checked', 'Diet and listed allergens checked', 'Delivery estimate checked'] : [])].filter(Boolean);
  if (!labels.length) return null;
  return (
    <section className="verified-checks" aria-label="Verified requirements">
      <strong><ShieldCheck size={16} /> Verified checks</strong>
      <ul>{labels.map(label => <li key={label}><Check size={11} aria-hidden="true" />{label}</li>)}</ul>
    </section>
  );
}

export function DishCard({ dish, selectable, disabled, starred, onSelect, onToggleStar }: { dish: Dish; selectable: boolean; disabled: boolean; starred?: boolean; onSelect: () => void; onToggleStar?: () => void }) {
  const total = dish.total ?? dish.price * dish.quantity;
  const diet = dish.jain_friendly ? 'Jain-friendly' : dish.veg_type === 'veg' ? 'Vegetarian' : dish.veg_type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  const listed = Array.isArray(dish.allergens) ? dish.allergens.map(allergenName) : null;
  const allergenLabel = listed?.length ? `Listed allergens: ${listed.join(', ')}` : listed ? 'No allergens listed' : 'Allergen information unavailable';
  const eta = dish.prep_minutes != null && dish.travel_minutes != null
    ? `${dish.prep_minutes} min preparation + ${dish.travel_minutes} min travel`
    : `${dish.eta_minutes} min estimated delivery`;
  return (
    <article className="dish-card">
      <span className="dish-name"><strong>{dish.name}</strong><small>{dish.restaurant_name}</small></span>
      <span className="dish-info"><strong>{rupees(total)}</strong><small><Clock3 size={13} /> {dish.eta_minutes} min</small></span>
      <span className="dish-actions">
        {onToggleStar && (
          <button type="button" className={'small-icon star-button' + (starred ? ' active' : '')} aria-label={starred ? 'Remove favourite ' + dish.name : 'Save favourite ' + dish.name} aria-pressed={Boolean(starred)} onClick={onToggleStar}>
            <Star size={15} fill={starred ? 'currentColor' : 'none'} />
          </button>
        )}
        {selectable && <button type="button" className="dish-add" aria-label={'Choose ' + dish.name} disabled={disabled} onClick={onSelect}><Plus size={18} /></button>}
      </span>
      <div className="dish-facts"><span>{dish.veg_type === 'veg' && <Leaf size={13} />}{diet}</span><span>{allergenLabel}</span></div>
      <details className="dish-why">
        <summary>Why this dish? <ChevronDown size={13} /></summary>
        <ul>
          <li>{dish.quantity} {dish.quantity === 1 ? 'portion' : 'portions'} × {rupees(dish.price)} costs {rupees(total)}.</li>
          <li>{eta}{dish.spice_level != null ? ` · Spice ${dish.spice_level}/5` : ''}.</li>
          <li>{diet}. {allergenLabel}.</li>
        </ul>
      </details>
    </article>
  );
}
