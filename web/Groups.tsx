import { ArrowRight, Check, Copy, LogOut, Minus, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { toast } from 'sonner';
import { useEffect, useState, type FormEvent } from 'react';
import { api, rupees, type GroupDetail, type GroupDish, type GroupRestaurant, type GroupSummary } from './api.js';

export function GroupsPanel({
  initialInvite,
  hostBudget,
  onStageReview,
}: {
  initialInvite?: string;
  hostBudget: number | null;
  onStageReview: () => void;
}) {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [restaurants, setRestaurants] = useState<GroupRestaurant[]>([]);
  const [selected, setSelected] = useState<GroupDetail | null>(null);
  const [menu, setMenu] = useState<GroupDish[]>([]);
  const [menuQuery, setMenuQuery] = useState('');
  const [name, setName] = useState('');
  const [restaurantId, setRestaurantId] = useState('');
  const [budget, setBudget] = useState('');
  const [inviteInput, setInviteInput] = useState(initialInvite ?? '');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refreshList() {
    const [groupList, shopList] = await Promise.all([
      api<{ groups: GroupSummary[] }>('groups'),
      api<{ restaurants: GroupRestaurant[] }>('groups/restaurants'),
    ]);
    setGroups(groupList.groups);
    setRestaurants(shopList.restaurants);
    if (!restaurantId && shopList.restaurants[0]) setRestaurantId(shopList.restaurants[0].id);
  }

  async function openGroup(id: string) {
    setError('');
    try {
      const [{ group }, menuRes] = await Promise.all([
        api<{ group: GroupDetail }>(`groups/${id}`),
        api<{ dishes: GroupDish[] }>(`groups/${id}/menu`).catch(() => ({ dishes: [] })),
      ]);
      setSelected(group);
      setMenu(menuRes.dishes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t open that group order.');
    }
  }

  useEffect(() => {
    void refreshList().catch(err => setError(err instanceof Error ? err.message : 'Couldn’t load groups.'));
  }, []);

  useEffect(() => {
    if (!selected || selected.status !== 'open') return;
    const stream = new EventSource(`/api/groups/${selected.id}/stream`);
    stream.addEventListener('group', (event: MessageEvent<string>) => {
      try { setSelected(JSON.parse(event.data) as GroupDetail); } catch { /* ignore malformed frame */ }
    });
    return () => stream.close();
  }, [selected?.id, selected?.status]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || !restaurantId) return;
    setBusy(true);
    setError('');
    try {
      const parsedBudget = budget.trim() === '' ? null : Number(budget);
      const { group } = await api<{ group: GroupDetail }>('groups', 'POST', {
        name: name.trim(),
        restaurant_id: restaurantId,
        ...(parsedBudget != null ? { budget: parsedBudget } : {}),
      });
      setName('');
      setBudget('');
      await refreshList();
      await openGroup(group.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create the group order.');
    } finally {
      setBusy(false);
    }
  }

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = inviteInput.trim();
    const match = /[?&]group=([\w-]{32})/.exec(raw);
    const invite = match?.[1] ?? raw;
    if (!invite) return;
    setBusy(true);
    setError('');
    try {
      const { group } = await api<{ group: GroupDetail }>('groups/join', 'POST', { invite });
      setInviteInput('');
      await refreshList();
      await openGroup(group.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired invite code.');
    } finally {
      setBusy(false);
    }
  }

  async function setQty(dishId: string, quantity: number) {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const { group } = await api<{ group: GroupDetail }>(`groups/${selected.id}/items/${dishId}`, 'PUT', {
        quantity,
        version: selected.version,
      });
      setSelected(group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t update your selection.');
      await openGroup(selected.id);
    } finally {
      setBusy(false);
    }
  }

  async function stage() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await api(`groups/${selected.id}/stage`, 'POST', { version: selected.version });
      onStageReview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t start group checkout.');
      await openGroup(selected.id);
    } finally {
      setBusy(false);
    }
  }

  async function unstage() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const { group } = await api<{ group: GroupDetail }>(`groups/${selected.id}/unstage`, 'POST', {});
      setSelected(group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t leave group checkout.');
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await api(`groups/${selected.id}/leave`, 'POST', {});
      setSelected(null);
      setMenu([]);
      await refreshList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t leave the group.');
    } finally {
      setBusy(false);
    }
  }

  if (selected) {
    const self = selected.members.find(member => member.is_self);
    const selfQty = (dishId: string) => self?.items.find(item => item.dish_id === dishId)?.quantity ?? 0;
    const shareUrl = selected.invite ? `${window.location.origin}/?group=${selected.invite}` : '';
    return (
      <div className="group-detail">
        <div className="group-top">
          <div>
            <strong>{selected.name}</strong>
            <small>{selected.restaurant?.name ?? 'Restaurant'} · {selected.members.length} {selected.members.length === 1 ? 'member' : 'members'} · {selected.status}</small>
          </div>
          <div className="group-top-actions">
            <button type="button" className="icon-button" aria-label="Refresh group" onClick={() => void openGroup(selected.id)}><RefreshCw size={15} /></button>
            <button type="button" className="text-button" onClick={() => { setSelected(null); setError(''); }}>All groups</button>
          </div>
        </div>

        <ul className="group-checks" aria-label="Group safety checks">
          <li className={selected.checks.individual_dietary ? 'ok' : 'warn'}><ShieldCheck size={13} /> Individual dietary checks {selected.checks.individual_dietary ? 'passed' : 'need review'}</li>
          <li className={selected.checks.restaurant_open ? 'ok' : 'warn'}><Check size={13} /> {selected.checks.restaurant_open ? 'Restaurant open' : 'Restaurant closed'}</li>
          <li className={selected.checks.within_budget ? 'ok' : 'warn'}><Check size={13} /> {selected.budget != null ? `Budget ${rupees(selected.budget)}${selected.remaining != null ? ` (${selected.remaining >= 0 ? rupees(selected.remaining) + ' left' : rupees(Math.abs(selected.remaining)) + ' over'})` : ''}` : 'No group budget set'}</li>
        </ul>

        <div className="group-members">
          {selected.members.map(member => (
            <div className="group-member" key={member.slot}>
              <div className="group-member-head">
                <strong>{member.is_self ? 'You' : `Member ${member.slot + 1}`}{member.slot === 0 ? ' (Host)' : ''}</strong>
                {member.diet_badge && <span className="diet-badge">{member.diet_badge}</span>}
              </div>
              {member.items.length ? (
                <ul>
                  {member.items.map(item => (
                    <li key={item.dish_id}>
                      <span>{item.quantity} × {item.name}</span>
                      <span>{rupees(item.price * item.quantity)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted-line">No dishes yet.</p>}
            </div>
          ))}
        </div>

        <div className="group-total">
          <span>Group total</span>
          <strong>{rupees(selected.total)}</strong>
        </div>

        {selected.is_host && shareUrl && selected.status === 'open' && (
          <div className="invite-box">
            <small>Shareable invite link (expires {new Date(selected.expires_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })})</small>
            <div className="token-field">
              <input readOnly value={shareUrl} aria-label="Group invite link" onFocus={event => event.target.select()} />
              <button type="button" className="icon-button" aria-label={copied ? 'Copied' : 'Copy invite link'} onClick={async () => {
                try { await navigator.clipboard.writeText(shareUrl); setCopied(true); toast.success('Group invite link copied'); }
                catch { toast.error('Select and copy the link manually.'); }
              }}>{copied ? <Check size={16} /> : <Copy size={16} />}</button>
            </div>
          </div>
        )}

        {selected.status === 'open' && menu.length > 0 && (
          <details className="group-menu" open={!self?.items.length}>
            <summary>Add your own eligible dishes ({menu.length})</summary>
            <input
              type="search"
              className="group-menu-search"
              placeholder="Search dishes…"
              aria-label="Search group menu"
              value={menuQuery}
              onChange={event => setMenuQuery(event.target.value)}
            />
            <ul>
              {menu.filter(dish => !menuQuery.trim() || dish.name.toLowerCase().includes(menuQuery.trim().toLowerCase())).map(dish => {
                const qty = selfQty(dish.dish_id);
                return (
                  <li key={dish.dish_id}>
                    <div>
                      <strong>{dish.name}</strong>
                      <small>{rupees(dish.price)} · {dish.jain_friendly ? 'Jain' : dish.veg_type}{dish.allergens?.length ? ` · ${dish.allergens.join(', ')}` : ''}</small>
                    </div>
                    <div className="stepper">
                      <button type="button" disabled={busy || qty === 0} aria-label={`Remove one ${dish.name}`} onClick={() => void setQty(dish.dish_id, qty - 1)}><Minus size={13} /></button>
                      <span>{qty}</span>
                      <button type="button" disabled={busy || qty >= 50} aria-label={`Add one ${dish.name}`} onClick={() => void setQty(dish.dish_id, qty + 1)}><Plus size={13} /></button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </details>
        )}

        {error && <p className="form-error" role="alert">{error}</p>}

        <div className="checkout-actions">
          {selected.is_host && selected.status === 'open' && (
            <button type="button" className="primary-button" disabled={busy || selected.total === 0} onClick={() => void stage()}>
              Review group order <ArrowRight size={15} />
            </button>
          )}
          {selected.is_host && selected.staged && (
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void unstage()}>Cancel group review</button>
          )}
          {selected.status === 'open' && (
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void leave()}>
              <LogOut size={15} /> {selected.is_host ? 'Close group' : 'Leave group'}
            </button>
          )}
        </div>
        {!selected.is_host && selected.status === 'open' && <p className="muted-line">Only the host can start checkout. Changes invalidate any active review.</p>}
        {hostBudget != null && selected.is_host && <p className="muted-line">Host’s saved meal budget ({rupees(hostBudget)}) still applies at checkout unless raised in preferences.</p>}
      </div>
    );
  }

  return (
    <div className="groups-home">
      <form className="modal-form" onSubmit={create}>
        <label>New group name<input value={name} maxLength={48} required placeholder="e.g. Friday Dinner" onChange={event => setName(event.target.value)} /></label>
        <div className="form-grid">
          <label>Restaurant<select value={restaurantId} onChange={event => setRestaurantId(event.target.value)}>{restaurants.map(shop => <option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>
          <label>Group budget (₹) <small>Optional</small><input type="number" min="1" max="100000" step="1" value={budget} placeholder="e.g. 1000" onChange={event => setBudget(event.target.value)} /></label>
        </div>
        <button type="submit" className="primary-button full" disabled={busy || !restaurants.length}><Users size={16} /> Create group order</button>
      </form>

      <form className="modal-form group-join" onSubmit={join}>
        <label>Join with invite link or code<input value={inviteInput} placeholder="Paste link or 32-char invite code" onChange={event => setInviteInput(event.target.value)} /></label>
        <button type="submit" className="secondary-button full" disabled={busy || !inviteInput.trim()}>Join group</button>
      </form>

      {error && <p className="form-error" role="alert">{error}</p>}

      {groups.length > 0 && (
        <div className="group-list">
          <strong>Your group orders</strong>
          {groups.map(group => (
            <button type="button" className="order-summary" key={group.id} onClick={() => void openGroup(group.id)}>
              <Users size={18} />
              <span><strong>{group.name}</strong><small>{group.restaurant?.name} · {group.status}{group.is_host ? ' · Host' : ''}</small></span>
              <ArrowRight size={15} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
