import {
  ArrowRight, ArrowUp, ShoppingBasket as Basket, CircleAlert, Clock3, Leaf, MapPin, Mic, MicOff, PackageCheck,
  Plus, RotateCcw, ShieldCheck, Sparkles, UserRound, Volume2,
} from 'lucide-react';
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  allergenName, api, loadAccount, portionCount, rupees, streamChat,
  type Account, type Cart, type Order, type Pane, type Profile, type Snapshot, type Trace, type Turn,
} from './api.js';
import { AccountForm, CartPanel, Checkout, GenieMark, Modal, OrderList, OrderSummary, PreferencesCard, ProfileForm, ToolTrace, Welcome } from './components.js';
import './styles.css';

type SpeechResult = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type Recognition = {
  lang: string;
  onresult: ((event: SpeechResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
const speechWindow = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const SpeechRecognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
const makeTurnId = () => crypto.randomUUID();
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pane, setPane] = useState<Pane | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [startupError, setStartupError] = useState('');
  const [liveTrace, setLiveTrace] = useState<Trace[]>([]);
  const [liveText, setLiveText] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const recognition = useRef<Recognition | null>(null);
  const active = useRef(false);
  const snapshotId = useRef(-1);
  const session = useRef(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const latestOrder = orders.find(order => order.status !== 'CANCELLED' && order.status !== 'DELIVERED');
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

  async function initialize() {
    const generation = ++session.current;
    snapshotId.current = -1;
    setStartupError('');
    setAccount(null);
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
    setVoiceError('');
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
    setPane(null);
  }

  async function signIn(mode: 'login' | 'signup', email: string, password: string) {
    const profile = account?.profile;
    const signupProfile = mode === 'signup' && profile
      ? { city: profile.city, address: profile.address, diet: profile.diet, budget: profile.budget, allergens: profile.allergens, lat:profile.lat, lng:profile.lng }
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

  function dictate() {
    if (!SpeechRecognition) return;
    if (listening) {
      recognition.current?.stop();
      return;
    }
    setVoiceError('');
    const input = new SpeechRecognition();
    input.lang = 'en-IN';
    input.onresult = event => {
      setDraft(previous => [previous, event.results[0][0].transcript].filter(Boolean).join(' ').slice(0, 1200));
      composer.current?.focus();
    };
    input.onerror = () => setVoiceError('Voice input is unavailable. You can still type your request.');
    input.onend = () => setListening(false);
    recognition.current = input;
    try {
      input.start();
      setListening(true);
    } catch {
      setVoiceError('Voice input is unavailable. You can still type your request.');
    }
  }

  function readReply(reply: string) {
    const synthesis = window.speechSynthesis;
    if (synthesis.speaking) {
      synthesis.cancel();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(reply);
    utterance.lang = 'en-IN';
    synthesis.speak(utterance);
  }

  function sendFromPane(text: string) {
    setPane(null);
    void send(text);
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
                    return (
                      <article className="chat-turn" key={turn.id}>
                        <div className="user-message">{turn.text}</div>
                        <div className="reply">
                          <GenieMark size={16} />
                          <div className="reply-body">
                            <div className="reply-name">Genie{result?.reply && 'speechSynthesis' in window && <button type="button" className="small-icon" aria-label="Read reply aloud" onClick={() => readReply(result.reply)}><Volume2 size={15} /></button>}</div>
                            {result ? (
                              <>
                                <p className="reply-text">{result.reply}</p>
                                {result.suggestions && result.suggestions.length > 0 && <div className="dish-list">
                                  {result.suggestions.map(dish => <div className="dish-card" key={dish.dish_id}>
                                    <span className="dish-name"><strong>{dish.name}</strong><small>{dish.restaurant_name}</small></span>
                                    <span className="dish-info">
                                      <strong>{rupees(dish.total ?? dish.price * dish.quantity)}</strong>
                                      <small><Clock3 size={13} /> {dish.eta_minutes} min</small>
                                    </span>
                                    {latest && <button type="button" className="dish-add" aria-label={'Choose ' + dish.name} disabled={unavailable} onClick={() => void send('Add ' + dish.dish_id)}><Plus size={18} /></button>}
                                    <div className="dish-facts">
                                      {dish.veg_type === 'veg' && <span><Leaf size={13} /> Vegetarian</span>}
                                      <span>{dish.allergens?.length ? 'Listed allergens: ' + dish.allergens.map(allergenName).join(', ') : 'No allergens listed'}</span>
                                    </div>
                                  </div>)}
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
                  placeholder={turns.length ? 'Message Genie…' : 'Try “Find me something spicy under ₹300”'}
                  value={draft} onChange={event => setDraft(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void send(draft);
                    }
                  }} />
                {SpeechRecognition && <button className={'mic-button' + (listening ? ' listening' : '')} type="button" disabled={unavailable} onClick={dictate} aria-label={listening ? 'Stop dictation' : 'Dictate message'} aria-pressed={listening}>
                  {listening ? <MicOff size={19} /> : <Mic size={19} />}
                </button>}
                <button className="send-button" type="submit" disabled={unavailable || !draft.trim()} aria-label="Send message"><ArrowUp size={23} strokeWidth={2} /></button>
              </form>
              {voiceError && <p className="form-error" role="alert">{voiceError}</p>}
              <div className="compose-helper"><span>English or Hinglish</span><span><ShieldCheck size={14} /> You confirm before Genie places an order</span></div>
            </div>
          </section>
          <aside className="side" aria-label="Cart and preferences">
            <CartPanel cart={cart} busy={unavailable} onSend={send} />
            {latestOrder && <OrderSummary order={latestOrder} onOpen={() => setPane('orders')} />}
            {account && <PreferencesCard profile={account.profile} onOpen={() => { if (!busy) setPane('profile'); }} />}
          </aside>
        </div>
        <footer className="site-footer">
          <span>Twiggy Genie</span>
          <p>Simulated orders · Unclear food requests may be sent to Groq. Avoid personal details.</p>
        </footer>
      </main>
      {pane === 'cart' && <Modal title="Cart" onClose={() => setPane(null)}><CartPanel cart={cart} busy={unavailable} onSend={sendFromPane} /></Modal>}
      {pane === 'orders' && <Modal title="Your orders" onClose={() => setPane(null)}><OrderList orders={orders} connected={connected} busy={unavailable} onSend={sendFromPane} /></Modal>}
      {pane === 'profile' && account && <Modal title="Delivery & preferences" onClose={() => setPane(null)}><ProfileForm profile={account.profile} onSave={saveProfile} /></Modal>}
      {pane === 'account' && account && <Modal title="Your account" onClose={() => setPane(null)}><AccountForm account={account} onAuth={signIn} onLogout={signOut} /></Modal>}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
