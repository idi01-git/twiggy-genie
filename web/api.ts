export const cities = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
export const allergens = [
  ['peanut', 'Peanuts'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['egg', 'Eggs'],
  ['gluten', 'Gluten'], ['soy', 'Soy'], ['shellfish', 'Shellfish'],
];
export const diets = [
  ['nonveg', 'Any diet'], ['veg', 'Vegetarian'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'],
] as const;

export type Profile = {
  lat?: number;
  lng?: number;
  city: string;
  address: string;
  budget: number | null;
  diet: typeof diets[number][0];
  allergens: string[];
};

export type Account = { profile: Profile; email: string | null; guest: boolean };
export type Preferences = {
  orders_count: number;
  favourite_restaurant: string | null;
  preferred_spice: number | null;
  typical_spend: number | null;
  top_dishes: Array<{ dish_id: string; name: string; count: number }>;
};
export type QuickAction = {
  label: string;
  prompt?: string;
  saveAllergens?: string[];
  switchDiet?: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  openProfile?: boolean;
};
export type SessionContext = {
  city: string;
  diet: typeof diets[number][0];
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
  pending_conflict: { type: string; key: string; summary: string; allergensSnapshot?: string[] } | null;
};
export type MealContext = { period: string; weather: string | null; city: string; prompt: string; usual: string | null; preferences?: Preferences; favourites?: Array<Dish & { eligible?: boolean }>; session_context?: SessionContext };
export type TokenMeta = { id: string; label: string; created_at: string | null; expires_at: string };
export type Dish = {
  dish_id: string;
  name: string;
  restaurant_name: string;
  price: number;
  quantity: number;
  total?: number;
  line_total?: number;
  eta_minutes: number;
  allergens: string[];
  veg_type: 'veg' | 'egg' | 'nonveg';
  spice_level: number;
  jain_friendly?: boolean;
  prep_minutes?: number;
  travel_minutes?: number;
  rating?: number;
  restaurant_id?: string;
};

export type Cart = {
  version: number;
  restaurant: { name: string; id: string } | null;
  items: Dish[];
  eta_minutes: number;
  total: number;
  max_total: number | null;
  warnings: string[];
};

export const orderStages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = typeof orderStages[number] | 'CANCELLED';
export type Order = Cart & {
  id: string;
  status: OrderStatus;
  address_summary: string;
  placed_at: string;
  cancellation_eligible: boolean;
};

export type Preview = {
  cart: Cart;
  address_summary: string;
  total: number;
  eta_minutes: number;
  expires_at: string;
  required_approvals: number;
  stage: number;
};

export type Trace = { name: string; ms: number; input?: Record<string, unknown>; result?: Record<string, unknown> & { ok?: boolean; code?: string } };
export type Reply = {
  reply: string;
  kind: 'message' | 'question' | 'suggestions' | 'preview' | 'approval_required' | 'order' | 'error';
  trace?: Trace[];
  reason?: string;
  suggestions?: Dish[];
  preview?: Preview;
  cart?: Cart;
  order?: Order;
  session_context?: SessionContext;
  quick_actions?: QuickAction[];
};
export type Turn = { id: string; text: string; reviewId?: string; result?: Reply; error?: string };
export type Snapshot = { cart: Cart | null; orders: Order[]; event_id: number };
export type GroupRestaurant = { id: string; name: string; cuisine: string };
export type GroupDish = { dish_id: string; name: string; price: number; veg_type: 'veg' | 'egg' | 'nonveg'; allergens: string[] | null; jain_friendly: boolean };
export type GroupLine = { dish_id: string; quantity: number; name: string; price: number };
export type GroupSummary = {
  id: string;
  name: string;
  restaurant: { id: string; name: string; cuisine: string; city: string; is_open: boolean } | null;
  budget: number | null;
  status: 'open' | 'closed' | 'placed' | 'expired';
  version: number;
  expires_at: string;
  is_host: boolean;
};
export type GroupDetail = GroupSummary & {
  invite?: string;
  staged: boolean;
  total: number;
  remaining: number | null;
  checks: { individual_dietary: boolean; same_restaurant: boolean; restaurant_open: boolean; within_budget: boolean };
  members: Array<{ slot: number; is_self: boolean; diet_badge?: string; items: GroupLine[] }>;
};
export type Pane = 'cart' | 'orders' | 'profile' | 'account' | 'mcp' | 'groups';

export const rupees = (value: number) => '₹' + value.toLocaleString('en-IN');
export const dietName = (diet: Profile['diet']) => diets.find(([value]) => value === diet)?.[1] ?? 'Any diet';
export const allergenName = (value: string) => allergens.find(([id]) => id === value)?.[1] ?? value.replaceAll('_', ' ');
export const portionCount = (cart: Cart | null) => cart?.items.reduce((sum, line) => sum + line.quantity, 0) ?? 0;

export class RequestError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function requestError(response: Response) {
  const data = await response.json().catch(() => null);
  const message = data?.message ?? data?.error?.message ?? (typeof data?.error === 'string' ? data.error : null);
  return new RequestError(message || 'The service couldn’t complete that request. Please try again.', response.status);
}

export async function api<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/' + path, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await requestError(response);
  return response.status === 204 ? undefined as T : response.json();
}

export async function loadAccount() {
  try {
    return await api<Account>('profile');
  } catch (error) {
    if (!(error instanceof RequestError) || error.status !== 401) throw error;
    await api('auth/guest', 'POST', {});
    return api<Account>('profile');
  }
}

export async function streamChat(
  turn: Turn,
  onDelta: (text: string) => void,
  onTrace: (trace: Trace) => void,
): Promise<Reply> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ text: turn.text, message_id: turn.id, review_message_id: turn.reviewId ?? null }),
  });
  if (!response.ok) throw await requestError(response);
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return response.json();
  if (!response.body) throw new Error('The reply was interrupted. Retry to reconnect.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: Reply | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : frames.pop() ?? '';
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const payload = JSON.parse(data);
        if (event === 'delta') onDelta(payload.text);
        if (event === 'tool') onTrace(payload);
        if (event === 'done') result = payload;
        if (event === 'error') throw new Error(payload.message || 'Genie couldn’t finish that request.');
      }
      if (done || result) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!result) throw new Error('The reply was interrupted. Retry to reconnect.');
  return result;
}
