import { toast } from 'sonner';
import {
  ArrowDownRight, ArrowRight, ArrowUpRight, BadgeCheck, ShoppingBasket as Basket, Check, ChevronDown, Clock3, CloudSun, Code2,
  Copy, Flame, IceCreamBowl, Leaf, LogOut, MapPin, Minus, PackageCheck, Plus, Settings2, ShieldCheck, Sparkles,
  Trash2, Truck, Utensils, X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  allergenName, allergens, api, cities, dietName, diets, orderStages, portionCount, rupees,
  type Account, type Cart, type MealContext, type Order, type OrderStatus, type Preview, type Profile, type SessionContext, type TokenMeta, type Trace,
} from './api.js';

export const promptIdeas = [
  { icon: Flame, title: 'Hinglish spicy veg', description: 'Under ₹300, no peanuts', prompt: '₹300 ke andar kuch teekha veg order kar do, moongfali nahi, 30 min mein' },
  { icon: Clock3, title: 'In a hurry', description: 'Dosa in 30 minutes', prompt: 'Show me dosa within 30 minutes' },
  { icon: IceCreamBowl, title: 'A sweet finish', description: 'Desserts under ₹300', prompt: 'Show me dessert under ₹300' },
];

export function GenieMark({ size = 19 }: { size?: number }) {
  return <span className="genie-mark" aria-hidden="true"><Sparkles size={size} strokeWidth={1.8} /></span>;
}

export function Welcome({ onPrompt, disabled }: { onPrompt: (text: string) => void; disabled: boolean }) {
  return (
    <>
      <section className="hero" aria-labelledby="welcome-title">
        <div className="hero-copy">
          <div className="hero-label"><Sparkles size={15} strokeWidth={1.8} /> Your food ordering assistant</div>
          <h1 id="welcome-title">What are you<br /><em>hungry for?</em></h1>
          <p>Tell Genie what you’re craving. Find dishes that fit your taste, budget, and time.</p>
        </div>
        <div className="hero-photo">
          <img src="/food.webp" alt="Masala dosa, paneer tikka, rice and chutneys" width={1200} height={480} fetchPriority="high" decoding="sync" />
        </div>
      </section>
      <section className="ideas" aria-labelledby="ideas-title">
        <h2 id="ideas-title"><ArrowDownRight size={16} strokeWidth={1.85} /> Try asking Genie</h2>
        <div className="idea-grid">
          {promptIdeas.map(({ icon: Icon, title, description, prompt }) => (
            <button key={title} className="idea" type="button" onClick={() => onPrompt(prompt)} disabled={disabled}>
              <span className="idea-icon"><Icon size={19} strokeWidth={1.65} /></span>
              <span className="idea-copy"><strong>{title}</strong><small>{description}</small></span>
              <ArrowUpRight className="idea-arrow" size={15} strokeWidth={1.8} />
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

export function CartPanel({ cart, busy, onSend }: { cart: Cart | null; busy: boolean; onSend: (text: string) => void }) {
  const count = portionCount(cart);
  return (
    <section className="cart-panel" aria-labelledby="cart-title">
      <header className="cart-head">
        <div><Basket size={20} strokeWidth={1.7} aria-hidden="true" /><h2 id="cart-title">Your cart</h2></div>
        <span className="cart-count">{count} {count === 1 ? 'item' : 'items'}</span>
      </header>
      {cart?.warnings.map(warning => <p className="cart-warning" key={warning}>{warning}</p>)}
      {cart && count > 0 ? (
        <>
          <div className="cart-store">
            <strong>{cart.restaurant?.name}</strong>
            <span><Clock3 size={14} /> {cart.eta_minutes} min</span>
          </div>
          <ul className="cart-list">
            {cart.items.map(item => (
              <li key={item.dish_id}>
                <div className="cart-line"><strong>{item.name}</strong><span>{rupees(item.line_total ?? item.quantity * item.price)}</span></div>
                <div className="cart-line-controls">
                  <div className="stepper">
                    <button type="button" disabled={busy || item.quantity <= 1} aria-label={'One fewer ' + item.name} onClick={() => onSend('Make ' + item.dish_id + ' ' + (item.quantity - 1))}><Minus size={13} /></button>
                    <span>{item.quantity}</span>
                    <button type="button" disabled={busy || item.quantity >= 50} aria-label={'One more ' + item.name} onClick={() => onSend('Make ' + item.dish_id + ' ' + (item.quantity + 1))}><Plus size={13} /></button>
                  </div>
                  <button className="small-icon" type="button" disabled={busy} aria-label={'Remove ' + item.name} onClick={() => onSend('Remove ' + item.dish_id)}><Trash2 size={15} /></button>
                </div>
              </li>
            ))}
          </ul>
          <div className="cart-foot">
            <div><span>Subtotal</span><strong>{rupees(cart.total)}</strong></div>
            <button className="primary-button full" type="button" disabled={busy} onClick={() => onSend('Review my cart')}>Review order <ArrowRight size={17} /></button>
          </div>
        </>
      ) : (
        <div className="cart-empty">
          <div className="basket-art" aria-hidden="true"><Basket size={42} strokeWidth={1.2} /><Sparkles className="basket-spark" size={16} strokeWidth={1.4} /></div>
          <strong>Your cart is empty</strong>
          <p>Ask Genie for a dish to get started. Your picks will appear here.</p>
        </div>
      )}
    </section>
  );
}

export function ContextBanner({ context, disabled, onPrompt }: { context: MealContext | null; disabled: boolean; onPrompt: (text: string) => void }) {
  if (!context) return null;
  const prefs = context.preferences;
  return (
    <div className="context-banner" aria-label="Contextual meal suggestions">
      <div className="context-info">
        <CloudSun size={16} strokeWidth={1.7} />
        <span><strong>{context.city}</strong> · {context.period}{context.weather ? ` · ${context.weather}` : ''}</span>
      </div>
      <div className="context-actions">
        <button type="button" className="text-button" disabled={disabled} onClick={() => onPrompt(context.prompt)}>{context.prompt}</button>
        {context.usual && <button type="button" className="text-button" disabled={disabled} onClick={() => onPrompt('My usual')}>My usual</button>}
        {context.favourites && context.favourites.filter(f => f.eligible !== false).slice(0, 2).map(fav => (
          <button type="button" key={fav.dish_id} className="text-button" disabled={disabled} onClick={() => onPrompt('Order ' + fav.dish_id)}>★ {fav.name}</button>
        ))}
        {prefs && prefs.orders_count > 0 && prefs.favourite_restaurant && (
          <span className="pref-chip" title="From delivered orders (never infers permanent diet/allergies)">
            Top: {prefs.favourite_restaurant}{prefs.typical_spend ? ` · ~${rupees(prefs.typical_spend)}` : ''}{prefs.preferred_spice != null ? ` · Spice ${prefs.preferred_spice}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

export function LiveRequirementsCard({
  profile,
  sessionContext,
  busy,
  onClearSession,
}: {
  profile?: Profile;
  sessionContext?: SessionContext | null;
  busy?: boolean;
  onClearSession?: () => void;
}) {
  if (!profile) return null;
  const diet = sessionContext?.diet ?? profile.diet;
  const profileAllergens = sessionContext?.profile_allergens ?? profile.allergens;
  const sessionAllergens = sessionContext?.session_allergens ?? [];
  const allAllergens = [...new Set([...profileAllergens, ...sessionAllergens])];
  const allergensConfirmed = sessionContext ? sessionContext.allergens_confirmed : true;
  const budget = sessionContext?.session_budget ?? sessionContext?.profile_budget ?? profile.budget;
  const strict = sessionContext?.strict_budget ?? false;
  const eta = sessionContext?.max_eta_minutes ?? null;
  const minSpice = sessionContext?.min_spice ?? null;
  const maxSpice = sessionContext?.max_spice ?? null;
  const spice = minSpice != null && maxSpice != null
    ? `Spice ${minSpice}–${maxSpice}/5`
    : minSpice != null
      ? `Spice ≥ ${minSpice}/5`
      : maxSpice != null
        ? `Spice ≤ ${maxSpice}/5`
        : null;
  const hasSessionState = sessionAllergens.length > 0 || sessionContext?.session_budget != null || eta != null || spice != null || (sessionContext?.rejected_count ?? 0) > 0;
  return (
    <section className="requirements-card" aria-label="Active requirements">
      <div className="requirements-head">
        <h2><ShieldCheck size={15} /> Your requirements</h2>
        {hasSessionState && onClearSession && (
          <button type="button" className="text-button req-clear" disabled={busy} onClick={onClearSession}>Clear</button>
        )}
      </div>
      <ul>
        <li><Check size={12} /> {dietName(diet)}</li>
        {allAllergens.length > 0 && (
          <li className={sessionAllergens.length > 0 && !allergensConfirmed ? 'req-pending' : undefined}>
            <Check size={12} /> No {allAllergens.map(allergenName).join(', ')}
            {sessionAllergens.length > 0 && !allergensConfirmed ? ' (unconfirmed)' : ''}
          </li>
        )}
        {budget != null && <li><Check size={12} /> {strict ? '< ' : '≤ '}{rupees(budget)}</li>}
        {eta != null && <li><Check size={12} /> Within {eta} min</li>}
        {spice && <li><Check size={12} /> {spice}</li>}
        {(sessionContext?.rejected_count ?? 0) > 0 && <li><Check size={12} /> {sessionContext!.rejected_count} skipped</li>}
      </ul>
    </section>
  );
}

const mcpToolCatalog = [
  ['search_restaurants', 'Filter open restaurants & eligible dishes together'],
  ['get_menu', 'Inspect one restaurant’s eligible menu'],
  ['add_to_cart', 'Add, set, remove or atomically swap cart lines'],
  ['view_cart', 'Read owned cart, version & optional usual order'],
  ['preview_order', 'Issue expiring 5-min quote bound to cart version'],
  ['place_order', 'Consume confirmation ID (2-stage above ₹2,000)'],
  ['track_order', 'Status, timeline & cancellation eligibility'],
  ['cancel_order', 'Cancel during PLACED or ACCEPTED only'],
] as const;

export function McpExplorer({ traces }: { traces: Trace[] }) {
  const [copied, setCopied] = useState(false);
  const endpoint = `${window.location.origin}/mcp`;
  const curl = `curl -sS ${window.location.origin}/api/eval/token -H 'Content-Type: application/json' -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;
  return (
    <div className="mcp-explorer">
      <p className="muted-line">Streamable HTTP MCP server at <code>{endpoint}</code> with Bearer authentication and Zod-validated schemas. Restaurant descriptions are stripped at ingest to block prompt injection.</p>
      <div className="token-field">
        <input readOnly value={curl} aria-label="Sample eval token command" onFocus={event => event.target.select()} />
        <button type="button" className="icon-button" aria-label={copied ? 'Copied' : 'Copy curl command'} onClick={async () => {
          try { await navigator.clipboard.writeText(curl); setCopied(true); toast.success('Token curl command copied'); } catch { toast.error('Select and copy the command manually.'); }
        }}>{copied ? <Check size={16} /> : <Copy size={16} />}</button>
      </div>
      <p className="oauth-note">
        RFC 9728 discovery: <a href="/.well-known/oauth-protected-resource" target="_blank" rel="noreferrer"><code>/.well-known/oauth-protected-resource</code></a> · Bearer header auth (no interactive OAuth login gate).
      </p>
      <div className="mcp-catalog">
        <strong>8 Registered MCP tools</strong>
        <ul>
          {mcpToolCatalog.map(([name, desc]) => (
            <li key={name}><code>{name}</code><span>{desc}</span></li>
          ))}
        </ul>
      </div>
      {traces.length > 0 && (
        <div className="mcp-live-trace">
          <strong>Session tool trace ({traces.length} calls, redacted)</strong>
          <ul>
            {traces.slice(-12).reverse().map((step, index) => (
              <li key={index}>
                <details>
                  <summary>
                    <code>{step.name}</code>
                    <span>{step.result?.ok === false ? step.result.code ?? 'Blocked' : 'OK'} · {Math.round(step.ms)} ms</span>
                  </summary>
                  <pre>{JSON.stringify({ input: step.input ?? {}, result: step.result ?? {} }, null, 2)}</pre>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function PreferencesCard({ profile, onOpen }: { profile?: Profile; onOpen: () => void }) {
  const activeAllergens = profile?.allergens?.length ?? 0;
  return (
    <section className="preferences-card" aria-labelledby="preferences-title">
      <span className="preferences-icon"><Settings2 size={20} strokeWidth={1.65} /></span>
      <div>
        <h2 id="preferences-title">Your food preferences</h2>
        <p>{profile && (profile.diet !== 'nonveg' || activeAllergens || profile.budget != null)
          ? [dietName(profile.diet), activeAllergens > 0 ? `${activeAllergens} allergen ${activeAllergens === 1 ? 'exclusion' : 'exclusions'}` : '', profile.budget != null ? rupees(profile.budget) + ' max' : ''].filter(Boolean).join(' · ')
          : 'Set your diet, allergens, and meal budget.'}</p>
        <button className="text-button" type="button" onClick={onOpen}>Edit preferences <ArrowUpRight size={14} /></button>
      </div>
    </section>
  );
}

const statusLabels: Record<OrderStatus, string> = {
  PLACED: 'Order placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing', OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};

export function OrderSummary({ order, onOpen }: { order: Order; onOpen: () => void }) {
  return (
    <button className="order-summary" type="button" onClick={onOpen}>
      <Truck size={20} strokeWidth={1.65} />
      <span><strong>{statusLabels[order.status]}</strong><small>{order.restaurant?.name}</small></span>
      <ArrowUpRight size={15} />
    </button>
  );
}

export function OrderList({ orders, connected, busy, onSend }: { orders: Order[]; connected: boolean; busy: boolean; onSend: (text: string) => void }) {
  if (!orders.length) return <div className="order-empty"><PackageCheck size={32} strokeWidth={1.4} /><strong>No orders yet</strong><p>Your placed orders will appear here.</p></div>;
  return (
    <div className="orders-list">
      <p className="order-stream"><i className={connected ? 'connected' : ''} />{connected ? 'Live order updates' : 'Connecting to order updates'}</p>
      {orders.map(order => {
        const currentStep = orderStages.findIndex(stage => stage === order.status);
        return (
          <article className="order-card" key={order.id}>
            <header>
              <div><strong>{order.restaurant?.name ?? 'Order'}</strong><small>{new Date(order.placed_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</small></div>
              <strong>{rupees(order.total)}</strong>
            </header>
            <p className="order-items">{order.items.map(item => item.quantity + ' × ' + item.name).join(', ')}</p>
            <p className="order-destination"><MapPin size={15} /> {order.address_summary}</p>
            <p className="order-status-label">{statusLabels[order.status]}</p>
            {currentStep >= 0 && <ol className="order-progress" aria-label="Order progress">
              {orderStages.map((stage, index) => <li key={stage} className={index <= currentStep ? 'reached' : ''} aria-current={index === currentStep ? 'step' : undefined}><i />{statusLabels[stage]}</li>)}
            </ol>}
            {order.cancellation_eligible && <button type="button" className="text-button" disabled={busy} onClick={() => onSend('Cancel order ' + order.id)}>Cancel order <X size={14} /></button>}
          </article>
        );
      })}
    </div>
  );
}

export function Checkout({ preview, stale, disabled, onSend }: { preview: Preview; stale: boolean; disabled: boolean; onSend: (text: string) => void }) {
  const [expired, setExpired] = useState(() => Date.now() >= Date.parse(preview.expires_at));
  useEffect(() => {
    const delay = Date.parse(preview.expires_at) - Date.now();
    setExpired(delay <= 0);
    if (delay > 0) {
      const timer = window.setTimeout(() => setExpired(true), delay);
      return () => window.clearTimeout(timer);
    }
  }, [preview.expires_at]);
  const reviewNeeded = expired || stale;
  const anotherApproval = preview.stage < preview.required_approvals;
  return (
    <section className="checkout">
      <header><div><BadgeCheck size={19} strokeWidth={1.7} /> {anotherApproval ? 'First approval' : 'Review your order'}</div><strong>{rupees(preview.total)}</strong></header>
      <div className="checkout-details">
        <p><Utensils size={15} />{preview.cart.items.map(item => `${item.quantity} × ${item.name}`).join(', ')}</p>
        <p><MapPin size={15} />{preview.address_summary}</p>
        <p><Clock3 size={15} />Estimated delivery in {preview.eta_minutes} min</p>
      </div>
      <div className="checkout-actions">
        <button type="button" className="primary-button" disabled={disabled} onClick={() => onSend(reviewNeeded ? 'Review my cart' : 'Yes')}>
          {reviewNeeded ? 'Get a fresh review' : anotherApproval ? 'Approve and continue' : 'Confirm demo order'}
          {reviewNeeded ? <ArrowRight size={16} /> : <Check size={16} />}
        </button>
        {!reviewNeeded && <button type="button" className="secondary-button" disabled={disabled} onClick={() => onSend('No')}>Keep editing</button>}
      </div>
      {reviewNeeded && <p className="checkout-note">{expired ? 'This review expired.' : 'Your cart has changed.'}</p>}
    </section>
  );
}

const toolLabels: Record<string, string> = {
  search_restaurants: 'Find eligible dishes', get_menu: 'Check restaurant menu', view_cart: 'Read current cart',
  add_to_cart: 'Update cart', preview_order: 'Review checkout', place_order: 'Apply approval',
  track_order: 'Check order status', cancel_order: 'Cancel order',
};

export function ToolTrace({ trace }: { trace: Trace[] }) {
  if (!trace.length) return null;
  return (
    <details className="tool-trace">
      <summary><Code2 size={15} /> {trace.length} tool {trace.length === 1 ? 'call' : 'calls'} <ChevronDown size={14} /></summary>
      <ul>
        {trace.map((step, index) => (
          <li key={index}>
            <div><strong>{toolLabels[step.name] ?? step.name}</strong><code>{step.name}</code></div>
            <span>{step.result?.ok === false ? step.result.code ?? 'Blocked' : 'OK'} · {Math.round(step.ms)} ms</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="modal" aria-labelledby="modal-title" onCancel={onClose} onClick={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="modal-sheet">
        <header><h2 id="modal-title">{title}</h2><button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={20} /></button></header>
        {children}
      </div>
    </dialog>
  );
}

export function ProfileForm({ profile, onSave, onForgetMemory }: { profile: Profile; onSave: (profile: Profile) => Promise<void>; onForgetMemory?: () => Promise<void> }) {
  const [value, setValue] = useState(() => ({
    ...profile,
    address: profile.address === profile.city + ' city centre' || profile.address === profile.city + ' delivery pin' ? '' : profile.address,
  }));
  const [saving, setSaving] = useState(false);
  const [memoryMsg, setMemoryMsg] = useState('');
  const [error, setError] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      await onSave(value);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save your preferences.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="modal-form" onSubmit={save}>
      <div className="form-grid">
        <label>Delivery city<select value={value.city} onChange={event => setValue({ ...value, city: event.target.value, address: '', lat:undefined, lng:undefined })}>{cities.map(city => <option key={city}>{city}</option>)}</select></label>
        <label>Diet<select value={value.diet} onChange={event => setValue({ ...value, diet: event.target.value as Profile['diet'] })}>{diets.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      </div>
      <label>Delivery address <small>Optional</small><input value={value.address ?? ''} maxLength={140} placeholder="Street, neighbourhood or landmark" onChange={event => setValue({ ...value, address: event.target.value })} /></label>
      <details className="delivery-pin">
        <summary>Delivery pin for ETA</summary>
        <p>Estimates use your city centre unless you set both coordinates. Changing the address label alone keeps the same pin.</p>
        <div className="form-grid">
          <label>Latitude<input type="number" min="-90" max="90" step="any" required={value.lng != null} value={value.lat ?? ''} onChange={event=>setValue({...value,lat:event.target.value === '' ? undefined : Number(event.target.value)})} /></label>
          <label>Longitude<input type="number" min="-180" max="180" step="any" required={value.lat != null} value={value.lng ?? ''} onChange={event=>setValue({...value,lng:event.target.value === '' ? undefined : Number(event.target.value)})} /></label>
        </div>
      </details>
      <label>Meal budget (₹) <small>Optional</small><input type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" value={value.budget ?? ''} placeholder="e.g. 500" onChange={event => setValue({ ...value, budget: event.target.value === '' ? null : Number(event.target.value) })} /></label>
      <fieldset>
        <legend>Allergens to exclude</legend>
        <div className="allergen-grid">
          {allergens.map(([id, label]) => (
            <label className="allergen-option" key={id}>
              <input type="checkbox" checked={value.allergens.includes(id)} onChange={event => setValue({
                ...value, allergens: event.target.checked ? [...value.allergens, id] : value.allergens.filter(item => item !== id),
              })} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary-button full" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save preferences'} <Check size={17} /></button>
      {onForgetMemory && (
        <div className="memory-reset">
          <button type="button" className="secondary-button full" onClick={async () => {
            try { await onForgetMemory(); setMemoryMsg('Past order suggestions cleared. Saved profile rules remain active.'); }
            catch (err) { setError(err instanceof Error ? err.message : 'Couldn’t clear order memory.'); }
          }}><Trash2 size={15} /> Forget order history suggestions</button>
          {memoryMsg && <p className="muted-line">{memoryMsg}</p>}
        </div>
      )}
    </form>
  );
}

export function AccountForm({
  account, onAuth, onLogout,
}: {
  account: Account;
  onAuth: (mode: 'login' | 'signup', email: string, password: string) => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      await onAuth(mode, String(data.get('email')).trim(), String(data.get('password')));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t access your account.');
    } finally {
      setPending(false);
    }
  }
  if (!account.guest) return <div className="modal-form"><p className="signed-in">Signed in as <strong>{account.email}</strong></p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button type="button" className="secondary-button" disabled={pending} onClick={async () => {
      setPending(true);
      setError('');
      try { await onLogout(); } catch (err) { setError(err instanceof Error ? err.message : 'Couldn’t sign out.'); }
      finally { setPending(false); }
    }}><LogOut size={16} /> {pending ? 'Signing out…' : 'Sign out'}</button>
    <McpToken />
  </div>;
  return (
    <div className="account-body">
      <div className="auth-tabs" aria-label="Account action">
        <button type="button" aria-pressed={mode === 'login'} disabled={pending} onClick={() => { setMode('login'); setError(''); }}>Sign in</button>
        <button type="button" aria-pressed={mode === 'signup'} disabled={pending} onClick={() => { setMode('signup'); setError(''); }}>Create account</button>
      </div>
      <form className="modal-form" onSubmit={submit}>
        <label>Email<input type="email" name="email" maxLength={254} required autoComplete="email" placeholder="you@example.com" /></label>
        <label>Password<input name="password" type="password" required minLength={8} maxLength={256} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="primary-button full" disabled={pending}>{pending ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'} <ArrowRight size={17} /></button>
      </form>
      <McpToken />
    </div>
  );
}

function McpToken() {
  const [token, setToken] = useState('');
  const [tokens, setTokens] = useState<TokenMeta[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);

  async function refreshTokens() {
    try {
      const res = await api<{ tokens: TokenMeta[] }>('tokens');
      setTokens(res.tokens);
    } catch { /* ignore when signed out */ }
  }

  useEffect(() => { void refreshTokens(); }, []);

  return (
    <details className="mcp-token">
      <summary><Code2 size={16} /> Connect an MCP client <ChevronDown size={16} /></summary>
      <p>Connect to <code>{window.location.origin}/mcp</code> over Streamable HTTP. Set the Authorization header to <code>Bearer</code> followed by your token.</p>
      {token && (
        <div className="token-field">
          <input aria-label="MCP bearer token" value={token} readOnly onFocus={event => event.target.select()} />
          <button type="button" className="icon-button" aria-label={copied ? 'Copied' : 'Copy MCP token'} onClick={async () => {
            try { await navigator.clipboard.writeText(token); setCopied(true); toast.success('MCP bearer token copied'); }
            catch { setError('Select and copy the token from the field.'); }
          }}>{copied ? <Check size={17} /> : <Copy size={17} />}</button>
        </div>
      )}
      <button className="secondary-button" type="button" disabled={pending} onClick={async () => {
        setPending(true);
        setError('');
        try {
          setToken((await api<{ token: string }>('token', 'POST', { label: 'Browser MCP client' })).token);
          await refreshTokens();
          toast.success('New MCP access token created');
        } catch (err) { setError(err instanceof Error ? err.message : 'Couldn’t create a token.'); }
        finally { setPending(false); }
      }}>{pending ? 'Creating…' : 'Generate access token'}</button>
      {tokens.length > 0 && (
        <ul className="token-list" aria-label="Active MCP tokens">
          {tokens.map(meta => (
            <li key={meta.id}>
              <span><strong>{meta.label}</strong><small>Expires {new Date(meta.expires_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</small></span>
              <button type="button" className="text-button" disabled={meta.id === 'legacy'} onClick={async () => {
                await api(`tokens/${meta.id}`, 'DELETE', {});
                await refreshTokens();
                toast.success('Access token revoked');
              }}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </details>
  );
}
