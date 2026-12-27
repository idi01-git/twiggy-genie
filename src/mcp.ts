import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { execute } from './commerce.js';

type Json = Record<string, any>;

const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const allergen = z.enum(['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish']);
const allergenExclusions = z.array(z.string().trim().min(1).max(32)).max(24)
  .describe('Listed allergens to exclude, such as peanut, tree_nut, dairy, egg, gluten, soy or shellfish.');
const dishId = z.string().regex(/^D\d{4}$/i).describe('Original dish ID, for example D0001.');
const restaurantId = z.string().regex(/^R\d{3}$/i).describe('Original restaurant ID, for example R001.');
const orderId = z.string().min(1).max(128).describe('Opaque order ID returned by place_order.');
const confirmationId = z.string().min(1).max(128).describe('Opaque approval ID returned by preview_order or a pending place_order result.');
const timestamp = z.string().datetime();
const count = z.number().int().nonnegative().safe();
const rupees = count.describe('Whole Indian rupees.');
const minutes = count.describe('Whole minutes.');
const quantity = z.number().int().min(1).max(50).describe('Number of portions, from 1 to 50.');
const spice = z.number().int().min(0).max(5).describe('Recorded spice level, where 0 is lowest and 5 is highest.');
const rating = z.number().min(0).max(5);

const mealConstraints = z.object({
  diet: diet.optional(),
  veg_only: z.boolean().optional(),
  exclude_allergens: allergenExclusions.optional(),
  budget: rupees.optional().describe('Total meal cap across all dishes and portions.'),
  max_price: rupees.optional().describe('Alias for budget.'),
  strict_budget: z.boolean().optional().describe('Require a total strictly below the meal cap.'),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
  max_eta_minutes: minutes.optional(),
}).strict();

const catalogueFilters = z.object({
  query: z.string().trim().min(1).max(160).optional().describe('Dish, restaurant or cuisine to search for, or an original catalogue ID.'),
  city: z.string().trim().min(1).max(40).optional().describe('Delivery city. Defaults to the signed-in profile city.'),
  cuisine: z.string().trim().min(1).max(48).optional(),
  restaurant_name: z.string().trim().min(1).max(96).optional(),
  dish_name: z.string().trim().min(1).max(96).optional(),
  category: z.string().trim().min(1).max(48).optional().describe('Catalogue cuisine category.'),
  restaurant_id: restaurantId.optional(),
  veg_only: z.boolean().optional(),
  diet: diet.optional(),
  max_price: rupees.optional().describe('Maximum candidate price for the requested number of portions.'),
  strict_budget: z.boolean().optional().describe('Require a price strictly below max_price.'),
  min_rating: rating.optional().describe('Minimum restaurant rating out of 5.'),
  max_eta_minutes: minutes.optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
  exclude_allergens: allergenExclusions.optional(),
  quantity: quantity.optional(),
  limit: z.number().int().min(1).max(100).optional().describe('Maximum matching dishes per page.'),
  cursor: z.string().regex(/^\d{1,6}$/).optional().describe('Pagination cursor from the previous response.'),
  sort: z.enum(['rating', 'price', 'eta']).optional(),
}).strict();

const restaurant = z.object({
  id: restaurantId,
  restaurant_id: restaurantId,
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating,
  is_open: z.boolean(),
  open_hours: z.string(),
  price_band: z.number().int().min(1).max(4),
  travel_minutes: minutes.nullable(),
}).strict();

const vegType = z.enum(['veg', 'egg', 'nonveg']);
const dish = z.object({
  id: dishId,
  dish_id: dishId,
  name: z.string(),
  restaurant_id: restaurantId,
  restaurant_name: z.string(),
  category: z.string(),
  price: rupees,
  veg_type: vegType,
  diet: vegType,
  jain_friendly: z.boolean(),
  allergens: z.array(allergen).nullable(),
  spice_level: spice,
  rating,
  prep_minutes: minutes,
  travel_minutes: minutes,
  eta_minutes: minutes,
}).strict();

const cartLine = dish.extend({ quantity, unit_price: rupees, line_price: rupees, line_total: rupees });
const currency = z.literal('INR');
const cart = z.object({
  items: z.array(cartLine),
  restaurant: restaurant.nullable(),
  version: count,
  total: rupees,
  currency,
  prep_minutes: minutes,
  travel_minutes: minutes,
  eta_minutes: minutes,
  constraints: mealConstraints,
  warnings: z.array(z.string()),
  profile_budget: rupees.nullable(),
  max_total: z.number().int().nullable(),
}).strict();

const preview = z.object({
  confirmation_id: confirmationId,
  cart,
  address_summary: z.string(),
  expires_at: timestamp,
  required_approvals: z.union([z.literal(1), z.literal(2)]),
  stage: z.union([z.literal(1), z.literal(2)]),
  total: rupees,
  currency,
  eta_minutes: minutes,
  next_action: z.enum(['CONFIRM_TO_CONTINUE', 'CONFIRM_TO_PLACE']),
}).strict();

const orderStatus = z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']);
const orderEvent = z.object({
  id: count,
  type: orderStatus,
  entity_id: orderId,
  version: count.nullable(),
  created_at: timestamp,
  status: orderStatus,
}).strict();

const order = cart.extend({
  id: orderId,
  order_id: orderId,
  address_summary: z.string(),
  status: orderStatus,
  placed_at: timestamp,
  updated_at: timestamp,
  estimated_arrival: timestamp,
  cancellation_eligible: z.boolean(),
  cancelled_reason: z.string().min(1).max(250).nullable(),
  simulated: z.literal(true),
  events: z.array(orderEvent),
});

const usual = z.object({
  items: z.array(cartLine),
  restaurant: restaurant.nullable(),
  total: rupees,
  currency,
  eta_minutes: minutes,
  past_orders: count,
}).strict();

const result = z.object({
  ok: z.boolean(),
  code: z.string().optional(),
  message: z.string().optional(),
}).strict();
const eligibilityFailure = {
  dish_id: dishId.optional(),
  restaurant_id: restaurantId.optional(),
  allergen: allergen.optional(),
  total: rupees.optional(),
  max_total: z.number().int().optional(),
  shortfall: count.optional(),
};
const pagination = {
  match_count: count.optional(),
  next_cursor: z.string().regex(/^\d{1,6}$/).nullable().optional(),
  reason: z.enum(['NO_ELIGIBLE_DISHES', 'CLOSED', 'WRONG_CITY']).optional(),
  conflict_hint: z.string().max(120).optional(),
};

const tools = {
  search_restaurants: {
    description: 'Find open restaurants and eligible matching dishes for your delivery profile. Get current prices, listed allergens and delivery estimates.',
    input: catalogueFilters,
    output: result.extend({ restaurants: z.array(restaurant.extend({ dishes: z.array(dish) })).optional(), ...pagination }),
    readOnly: true,
  },
  get_menu: {
    description: 'See one restaurant’s availability and eligible dishes with price, spice, listed allergens and delivery estimates.',
    input: catalogueFilters.extend({ restaurant_id: restaurantId }),
    output: result.extend({ restaurant: restaurant.optional(), dishes: z.array(dish).optional(), ...pagination }),
    readOnly: true,
  },
  add_to_cart: {
    description: 'Add or edit an owned cart line. Set replaces its quantity. Replace swaps the old replace_dish_id for dish_id atomically. All edits validate the entire cart.',
    input: z.object({
      dish_id: dishId,
      quantity: quantity.optional(),
      mode: z.enum(['add', 'set', 'remove', 'replace']).optional(),
      replace_dish_id: dishId.optional(),
      cart_version: count.optional().describe('Current cart revision for edits made against a previously viewed cart.'),
      request_id: z.string().trim().min(1).max(160).optional().describe('Unique client request ID for safe retries of the same edit.'),
      constraints: mealConstraints.optional(),
      meal_constraints: mealConstraints.optional().describe('Alias for constraints.'),
    }).strict(),
    output: result.extend({ cart: cart.optional(), alternative: dish.extend({ quantity }).optional(), ...eligibilityFailure }),
    readOnly: false,
  },
  view_cart: {
    description: 'Read the current owned cart, revision, prices, constraints and delivery estimate. Optionally suggest a usual order from eligible past deliveries.',
    input: z.object({ include_usual: z.boolean().optional() }).strict(),
    output: result.extend({ cart: cart.optional(), usual: usual.nullable().optional() }),
    readOnly: true,
  },
  preview_order: {
    description: 'Review the exact cart, delivery address label, total and expiration. Show this quote to the user and request approval before calling place_order.',
    input: z.object({ cart_version: count.optional(), expected_cart_version: count.optional() }).strict(),
    output: result.extend({ cart: cart.optional(), preview: preview.optional(), confirmation_id: confirmationId.optional(), ...eligibilityFailure }),
    readOnly: false,
  },
  place_order: {
    description: 'Submit a fresh checkout confirmation only after the user approves the matching quote. Above ₹2,000, separately show the second quote and obtain a second approval before submitting its new ID.',
    input: z.object({ confirmation_id: confirmationId }).strict(),
    output: result.extend({ order: order.optional(), preview: preview.optional(), confirmation_id: confirmationId.optional(), replayed: z.boolean().optional(), ...eligibilityFailure }),
    readOnly: false,
    idempotent: true,
  },
  track_order: {
    description: 'Read the current status, event timeline, estimated arrival and cancellation eligibility of an owned simulated order.',
    input: z.object({ order_id: orderId }).strict(),
    output: result.extend({ order: order.optional() }),
    readOnly: true,
  },
  cancel_order: {
    description: 'Cancel an owned simulated order before preparation starts. Repeating the cancellation returns the cancelled order.',
    input: z.object({ order_id: orderId, reason: z.string().trim().min(1).max(250).optional() }).strict(),
    output: result.extend({ order: order.optional() }),
    readOnly: false,
    idempotent: true,
  },
} as const;

export function validateInput(name: string, input: unknown): Json {
  if (!Object.hasOwn(tools, name)) throw new Error('Unknown commerce tool');
  return tools[name as keyof typeof tools].input.parse(input === undefined ? {} : input);
}

export async function handleMcp(req: Request, res: Response, userId: string): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    res.setHeader('Allow', 'POST, DELETE');
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'GET event streams are unavailable for stateless tools.' }, id: null });
    return;
  }

  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  for (const [name, tool] of Object.entries(tools)) {
    server.registerTool(name, {
      description: tool.description,
      inputSchema: tool.input,
      outputSchema: tool.output,
      annotations: { readOnlyHint: tool.readOnly, openWorldHint: false,
        ...('idempotent' in tool ? { idempotentHint: tool.idempotent } : {}) },
    }, async (input: Json) => {
      const value = execute(userId, name, input);
      const serialized = JSON.stringify(value);
      return {
        structuredContent: JSON.parse(serialized),
        content: [{ type: 'text' as const, text: serialized }],
        isError: !value.ok,
      };
    });
  }
  res.once('close', () => { void server.close().catch(() => {}); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

export async function openTools(url: string, token: string): Promise<{
  call: (name: string, input: Json) => Promise<Json>;
  close: () => Promise<void>;
}> {
  const client = new Client({ name: 'twiggy-genie-chat', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' },
  });
  try {
    await client.connect(transport, { timeout: 5000 });
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
  return {
    async call(name, input) {
      try {
        const response = await client.callTool({ name, arguments: input }, undefined, { timeout: 5000 });
        if (response.structuredContent && typeof response.structuredContent === 'object') {
          return response.structuredContent as Json;
        }
        const body = Array.isArray(response.content) ? response.content.find((item) => item.type === 'text') : undefined;
        if (body && typeof body.text === 'string') {
          if (response.isError && body.text.includes('Input validation error:')) {
            return { ok: false, code: 'INVALID_INPUT', message: 'That tool request has invalid arguments.' };
          }
          const parsed: unknown = JSON.parse(body.text);
          if (parsed && typeof parsed === 'object' && 'ok' in parsed) return parsed as Json;
        }
      } catch {
        return { ok: false, code: 'TOOL_UNAVAILABLE', message: 'The commerce tool could not be reached.' };
      }
      return { ok: false, code: 'TOOL_UNAVAILABLE', message: 'The commerce tool returned no result.' };
    },
    close: () => client.close(),
  };
}
