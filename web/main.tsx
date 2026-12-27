import { Toaster, toast } from 'sonner';
import {
  ArrowUp, ShoppingBasket as Basket, CircleAlert, Code2, MapPin, Mic, MicOff, PackageCheck,
  RotateCcw, ShieldCheck, Sparkles, UserRound, Users, Volume2, VolumeX,
} from 'lucide-react';
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api, loadAccount, portionCount, streamChat,
  type Account, type Cart, type MealContext, type Order, type Pane, type Profile, type Snapshot, type Trace, type Turn,
} from './api.js';
import {
  AccountForm, CartPanel, Checkout, ContextBanner, GenieMark, LiveRequirementsCard, McpExplorer,
  Modal, OrderList, OrderSummary, PreferencesCard, ProfileForm, ToolTrace, Welcome,
} from './components.js';
import { GroupsPanel } from './Groups.js';
import { DishCard, VerifiedChecks } from './Results.js';
import { useVoice } from './voice.js';
import './styles.css';

const makeTurnId = () => crypto.randomUUID();
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
const initialGroupInvite = () => new URLSearchParams(window.location.search).get('group') ?? '';

function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [context, setContext] = useState<MealContext | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pane, setPane] = useState<Pane | null>(() => initialGroupInvite() ? 'groups' : null);
  const [groupInvite] = useState(initialGroupInvite);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [startupError, setStartupError] = useState('');
  const [liveTrace, setLiveTrace] = useState<Trace[]>([]);
  const [liveText, setLiveText] = useState('');
  const voice = useVoice();
  const active = useRef(false);
  const snapshotId = useRef(-1);
  const session = useRef(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const latestOrder = orders.find(order => order.status !== 'CANCELLED' && order.status !== 'DELIVERED');
  const allTraces = turns.flatMap(turn => turn.result?.trace ?? []);
  const latestSessionContext = turns.findLast(turn => turn.result?.session_context)?.result?.session_context ?? context?.session_context ?? null;
  const accountReady = account !== null;
  const unavailable = !accountReady || busy;

  function updateCart(next: Cart | null) {
    setCart(previous => next && (!previous || next.version >= previous.version) ? next : previous);
  }

  async function syncCommerce(generation: number, fallback = false) {
    const [cartResult, orderResult] = await Promise.allSettled([
      api<{ cart: Cart }>('cart'),
      api<{ orders: Order[] }>('orders'),
    ]);
    if (session.current !== generation || (fallback && snapshotId.current >= 0)) return;
    if (cartResult.status === 'fulfilled') updateCart(cartResult.value.cart);
    if (orderResult.status === 'fulfilled') setOrders(orderResult.value.orders);
  }

  async function loadContext(generation: number) {
    try {
      const data = await api<MealContext>('context');
      if (session.current === generation) setContext(data);
    } catch { /* weather/context is optional */ }
  }

  async function initialize() {
    const generation = ++session.current;
    snapshotId.current = -1;
    setStartupError('');
    setAccount(null);
    setContext(null);
    setCart(null);
    setOrders([]);
    setTurns([]);
    try {
      const nextAccount = await loadAccount();
      const [history] = await Promise.allSettled([
        api<{ messages: Array<Pick<Turn, 'text' | 'result'> & { id?: string }> }>('chat'),
        syncCommerce(generation),
      ]);
      if (session.current !== generation) return;
      if (history.status === 'fulfilled') {
        setTurns(history.value.messages.map(message => ({ ...message, id: message.id ?? makeTurnId() })));
      }
      setAccount(nextAccount);
      void loadContext(generation);
    } catch (error) {
      if (session.current === generation) setStartupError(errorText(error));
    }
  }

  useEffect(() => { void initialize(); }, []);

  useEffect(() => {
    if (!accountReady) return;
    const generation = session.current;
    const events = new EventSource('/api/events');
    setConnected(false);
    events.onopen = () => setConnected(true);
    events.onerror = () => {
      setConnected(false);
      void syncCommerce(generation, true);
    };
    events.addEventListener('snapshot', (event: MessageEvent<string>) => {
      const snapshot = JSON.parse(event.data) as Snapshot;
      if (session.current !== generation || snapshot.event_id < snapshotId.current) return;
      snapshotId.current = snapshot.event_id;
      updateCart(snapshot.cart);
      setOrders(snapshot.orders);
      setConnected(true);
    });
    return () => events.close();
  }, [accountReady]);

  useEffect(() => {
    if (!accountReady || connected) return;
    const timer = window.setInterval(() => void syncCommerce(session.current), 5000);
    return () => clearInterval(timer);
  }, [accountReady, connected]);

  function scrollToTail() {
    requestAnimationFrame(() => tail.current?.scrollIntoView({ block: 'end' }));
  }

  async function send(text: string, retry?: Turn) {
    const message = text.trim();
    if (!message || !accountReady || active.current || message.length > 1200) return;
    const generation = session.current;
    const latest = turns.at(-1);
    const turn = retry ?? { id: makeTurnId(), text: message, reviewId: latest?.result?.preview ? latest.id : undefined };
    active.current = true;
    setBusy(true);
    setDraft('');
    voice.setNotice('');
    setLiveTrace([]);
    setLiveText('');
    if (retry) {
      setTurns(previous => previous.map(item => item.id === turn.id ? { id: turn.id, text: turn.text } : item));
    } else {
      setTurns(previous => [...previous, turn]);
    }
    scrollToTail();
    try {
      const result = await streamChat(turn, delta => setLiveText(text => text + delta), trace => setLiveTrace(previous => [...previous, trace]));
      if (session.current !== generation) return;
      setTurns(previous => previous.map(item => item.id === turn.id ? { ...turn, result, error: undefined } : item));
      if (result.cart) updateCart(result.cart);
      if (result.order) {
        const order = result.order;
        setOrders(previous => previous.some(item => item.id === order.id)
          ? previous.map(item => item.id === order.id && item.status === order.status ? order : item)
          : [order, ...previous]);
      }
      void syncCommerce(generation, true);
    } catch (error) {
      if (session.current !== generation) return;
      setTurns(previous => previous.map(item => item.id === turn.id ? { ...turn, error: errorText(error) } : item));
      void syncCommerce(generation, true);
    } finally {
      setBusy(false);
      active.current = false;
      scrollToTail();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(draft);
  }

  async function saveProfile(profile: Profile) {
    const next = await api<Account>('profile', 'PATCH', {
      city: profile.city, address: profile.address, diet: profile.diet, budget: profile.budget, allergens: profile.allergens,
      lat: profile.lat, lng: profile.lng,
    });
    setAccount(next);
    await syncCommerce(session.current);
    void loadContext(session.current);
    setPane(null);
  }

  async function forgetMemory() {
    await api('memory', 'DELETE', {});
    toast.success('Order history suggestions cleared');
    void loadContext(session.current);
  }

  async function toggleFavourite(dishId: string, currentlyStarred: boolean) {
    try {
      if (currentlyStarred) {
        await api(`favourites/${dishId}`, 'DELETE', {});
        toast('Removed from favourites');
      } else {
        await api('favourites', 'POST', { dish_id: dishId });
        toast.success('Saved to favourites');
      }
      void loadContext(session.current);
    } catch { toast.error('Could not update favourites'); }
  }

  async function saveAllergensToProfile(nextAllergens: string[]) {
    if (!account) return;
    try {
      const merged = [...new Set([...account.profile.allergens, ...nextAllergens])];
      const next = await api<Account>('profile', 'PATCH', { allergens: merged });
      setAccount(next);
      toast.success('Allergens saved to your profile');
      void loadContext(session.current);
    } catch { toast.error('Could not save allergens to profile'); }
  }

  async function signIn(mode: 'login' | 'signup', email: string, password: string) {
    const profile = account?.profile;
    const signupProfile = mode === 'signup' && profile
      ? { city: profile.city, address: profile.address, diet: profile.diet, budget: profile.budget, allergens: profile.allergens, lat: profile.lat, lng: profile.lng }
      : undefined;
    await api('auth/' + mode, 'POST', { email, password, profile: signupProfile });
    setPane(null);
    setDraft('');
    await initialize();
  }

  async function signOut() {
    await api('auth/logout', 'POST', {});
    setPane(null);
    setDraft('');
    await initialize();
  }

  function sendFromPane(text: string) {
    setPane(null);
    void send(text);
  }

  function stageGroupReview() {
    setPane(null);
    void syncCommerce(session.current).then(() => send('Review my cart'));
  }

  const cartCount = portionCount(cart);
  return (
    <>
      <header className="site-header">
        <div className="header-inner">
          <a className="wordmark" href="/" aria-label="Twiggy Genie home">
            <GenieMark size={22} /><span>Twiggy <em>Genie</em></span>
          </a>
          <button className="delivery-button" type="button" disabled={unavailable} onClick={() => setPane('profile')}>
            <MapPin size={18} strokeWidth={1.85} />
            <span><small>Deliver to</small><strong>{account?.profile.city ?? 'Delivery city'}</strong></span>
          </button>
          <nav aria-label="Account and orders">
            <button className="nav-button mobile-cart" type="button" aria-label={`Cart, ${cartCount} items`} onClick={() => setPane('cart')}>
              <Basket size={19} strokeWidth={1.8} /><b>{cartCount}</b>
            </button>
            <button className="nav-button" type="button" onClick={() => setPane('groups')} aria-label="Group order"><Users size={18} strokeWidth={1.8} /><span>Group</span></button>
            <button className="nav-button" type="button" onClick={() => setPane('mcp')} aria-label="MCP inspector"><Code2 size={18} strokeWidth={1.8} /><span>MCP</span></button>
            <button className="nav-button" type="button" onClick={() => setPane('orders')} aria-label="Orders"><PackageCheck size={18} strokeWidth={1.8} /><span>Orders</span></button>
            <button className="account-button" type="button" disabled={unavailable} onClick={() => setPane('account')} aria-label={account?.guest === false ? 'Account' : 'Sign in'}>
              <UserRound size={17} strokeWidth={1.8} /><span>{account?.guest === false ? 'Account' : 'Sign in'}</span>
            </button>
          </nav>
        </div>
      </header>
      <main className="workspace">
        <div className="work-grid">
          <section className="chat" aria-label="Chat with Genie">
            <ContextBanner context={context} disabled={unavailable} onPrompt={send} />
            {turns.length ? (
              <>
                <div className="conversation-head">
                  <div><GenieMark /><h1>Chat with Genie</h1></div>
                  <span><i /> Simulated ordering</span>
                </div>
                <div className="chat-log">
                  {turns.map((turn, index) => {
                    const latest = index === turns.length - 1;
                    const result = turn.result;
                    const reading = voice.speaking === turn.id;
                    return (
                      <article className="chat-turn" key={turn.id}>
                        <div className="user-message">{turn.text}</div>
                        <div className="reply">
                          <GenieMark size={16} />
                          <div className="reply-body">
                            <div className="reply-name">
                              Genie
                              {result?.reply && (
                                <button type="button" className="small-icon" aria-label={reading ? 'Stop reading aloud' : 'Read reply aloud'} onClick={() => voice.read(turn.id, result.reply)}>
                                  {reading ? <VolumeX size={15} /> : <Volume2 size={15} />}
                                </button>
                              )}
                            </div>
                            {result ? (
                              <>
                                <p className="reply-text">{result.reply}</p>
                                {latest && result.quick_actions && result.quick_actions.length > 0 && (
                                  <div className="quick-actions" role="group" aria-label="Quick choices">
                                    {result.quick_actions.map(action => (
                                      <button
                                        key={action.label}
                                        type="button"
                                        className="quick-action-chip"
                                        disabled={unavailable}
                                        onClick={() => {
                                          if (action.saveAllergens?.length) void saveAllergensToProfile(action.saveAllergens);
                                          else if (action.switchDiet && action.prompt) {
                                            const nextDiet = action.switchDiet;
                                            const nextPrompt = action.prompt;
                                            void (async () => {
                                              try {
                                                const next = await api<Account>('profile', 'PATCH', { diet: nextDiet });
                                                setAccount(next);
                                                await syncCommerce(session.current);
                                                void loadContext(session.current);
                                                toast.success(nextDiet === 'nonveg' ? 'Preference set to Any diet' : `Preference set to ${nextDiet}`);
                                                await send(nextPrompt);
                                              } catch { toast.error('Could not update diet preference'); }
                                            })();
                                          }
                                          else if (action.openProfile) setPane('profile');
                                          else if (action.prompt) void send(action.prompt);
                                        }}
                                      >
                                        {action.label}
                                      </button>
                                    ))}
                                  </div>
                                )}
                                <VerifiedChecks result={result} />
                                {result.suggestions && result.suggestions.length > 0 && <div className="dish-list">
                                  {result.suggestions.map(dish => {
                                    const starred = Boolean(context?.favourites?.some(fav => fav.dish_id === dish.dish_id));
                                    return (
                                      <DishCard
                                        key={dish.dish_id}
                                        dish={dish}
                                        selectable={latest}
                                        disabled={unavailable}
                                        starred={starred}
                                        onSelect={() => void send('Add ' + dish.dish_id)}
                                        onToggleStar={() => void toggleFavourite(dish.dish_id, starred)}
                                      />
                                    );
                                  })}
                                </div>}
                                {latest && result.preview && <Checkout preview={result.preview} stale={cart != null && result.preview.cart.version !== cart.version} disabled={unavailable} onSend={send} />}
                                {result.order && <div aria-live="polite"><OrderSummary order={orders.find(o => o.id === result.order?.id) ?? result.order} onOpen={() => setPane('orders')} /></div>}
                                <ToolTrace trace={result.trace ?? []} />
                              </>
                            ) : turn.error ? (
                              <div className="turn-error" role="alert"><p>{turn.error}</p>{latest && <button type="button" className="text-button" disabled={unavailable} onClick={() => void send(turn.text, turn)}><RotateCcw size={14} /> Retry message</button>}</div>
                            ) : latest && busy ? (
                              <div aria-live="polite">
                                {liveText ? <p className="reply-text">{liveText}</p> : <p className="thinking"><span />{liveTrace.length ? 'Checking what fits…' : 'Working on your request…'}</p>}
                                <ToolTrace trace={liveTrace} />
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                  <div className="chat-tail" ref={tail} />
                </div>
              </>
            ) : <Welcome onPrompt={send} disabled={unavailable} />}
            <div className="compose-area">
              {startupError && <div className="startup-error" role="alert"><CircleAlert size={17} /><span>{startupError}</span><button className="text-button" type="button" onClick={() => void initialize()}>Retry</button></div>}
              <form className="composer" onSubmit={handleSubmit}>
                <Sparkles className="compose-spark" size={21} strokeWidth={1.7} aria-hidden="true" />
                <textarea ref={composer} rows={1} aria-label="Message Genie" maxLength={1200}
                  placeholder={turns.length ? 'Message Genie…' : 'Try “₹300 ke andar kuch teekha veg, moongfali nahi”'}
                  value={draft} onChange={event => setDraft(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void send(draft);
                    }
                  }} />
                <button type="button" className="lang-toggle" aria-label={`Voice language: ${voice.language === 'auto' ? 'Auto (Hinglish)' : voice.language === 'en-IN' ? 'English' : 'Hindi'}. Click to switch.`} onClick={() => voice.changeLanguage(voice.language === 'auto' ? 'en-IN' : voice.language === 'en-IN' ? 'hi-IN' : 'auto')}>
                  {voice.language === 'auto' ? 'AUTO' : voice.language === 'en-IN' ? 'EN' : 'HI'}
                </button>
                <button className={'mic-button' + (voice.listening ? ' listening' : '') + (voice.transcribing ? ' transcribing' : '')} type="button" disabled={unavailable || voice.transcribing} onClick={() => voice.dictate(transcript => {
                  setDraft(previous => [previous, transcript].filter(Boolean).join(' ').slice(0, 1200));
                  composer.current?.focus();
                })} aria-label={voice.transcribing ? 'Transcribing audio' : voice.listening ? 'Stop dictation' : 'Dictate message'} aria-pressed={voice.listening}>
                  {voice.listening ? <MicOff size={19} /> : <Mic size={19} />}
                </button>
                <button className="send-button" type="submit" disabled={unavailable || !draft.trim()} aria-label="Send message"><ArrowUp size={23} strokeWidth={2} /></button>
              </form>
              {voice.notice && <p className="form-error voice-notice" role="alert">{voice.notice}</p>}
              <div className="compose-helper">
                <span>
                  {voice.transcribing
                    ? 'Transcribing with Whisper v3…'
                    : voice.listening
                      ? (voice.interim ? `Hearing: “${voice.interim}”` : voice.mode === 'whisper' ? `Recording ${voice.recordSeconds.toFixed(1)}s (Whisper v3)… click mic to stop` : 'Listening… speak now (edit before sending)')
                      : (
                        <>
                          Voice: {voice.engine === 'whisper' ? 'Whisper v3' : 'Browser'} ·{' '}
                          <button type="button" className="inline-switch" onClick={() => voice.changeEngine(voice.engine === 'whisper' ? 'browser' : 'whisper')}>
                            switch to {voice.engine === 'whisper' ? 'Browser' : 'Whisper v3'}
                          </button>
                        </>
                      )}
                </span>
                <span><ShieldCheck size={14} /> You confirm before Genie places an order</span>
              </div>
            </div>
          </section>
          <aside className="side" aria-label="Cart and preferences">
            <CartPanel cart={cart} busy={unavailable} onSend={send} />
            <LiveRequirementsCard
              profile={account?.profile}
              sessionContext={latestSessionContext}
              busy={unavailable}
              onClearSession={() => void send('reset session')}
            />
            {latestOrder && <OrderSummary order={latestOrder} onOpen={() => setPane('orders')} />}
            {account && <PreferencesCard profile={account.profile} onOpen={() => { if (!busy) setPane('profile'); }} />}
          </aside>
        </div>
        <footer className="site-footer">
          <span>Twiggy Genie</span>
          <p>Simulated orders · Food requests may be sent to Groq/OpenRouter. Avoid personal details.</p>
        </footer>
      </main>
      {pane === 'cart' && <Modal title="Cart" onClose={() => setPane(null)}><CartPanel cart={cart} busy={unavailable} onSend={sendFromPane} /></Modal>}
      {pane === 'orders' && <Modal title="Your orders" onClose={() => setPane(null)}><OrderList orders={orders} connected={connected} busy={unavailable} onSend={sendFromPane} /></Modal>}
      {pane === 'groups' && <Modal title="Group order" onClose={() => setPane(null)}><GroupsPanel initialInvite={groupInvite} hostBudget={account?.profile.budget ?? null} onStageReview={stageGroupReview} /></Modal>}
      {pane === 'mcp' && <Modal title="MCP tools & trace" onClose={() => setPane(null)}><McpExplorer traces={allTraces} /></Modal>}
      {pane === 'profile' && account && <Modal title="Delivery & preferences" onClose={() => setPane(null)}><ProfileForm profile={account.profile} onSave={saveProfile} onForgetMemory={forgetMemory} /></Modal>}
      {pane === 'account' && account && <Modal title="Your account" onClose={() => setPane(null)}><AccountForm account={account} onAuth={signIn} onLogout={signOut} /></Modal>}
      <Toaster
        position="bottom-center"
        toastOptions={{
          style: {
            background: 'var(--surface)',
            color: 'var(--ink)',
            border: '1px solid var(--line)',
            fontFamily: 'inherit',
            fontSize: '13px',
          },
        }}
      />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
