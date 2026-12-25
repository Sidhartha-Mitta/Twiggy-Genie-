import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, rupees, type PublicGroup } from "../api";
import { Logo, Plus, Shield, Users } from "./Icons";

/** A stable id for this browser, so a friend can remove their own picks. */
function participantId(): string {
  let id = localStorage.getItem("twiggy-participant");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("twiggy-participant", id);
  }
  return id;
}

/**
 * The page a friend opens from a group-order link. No account: they give a name and pick dishes
 * from the host's restaurant. The menu is already limited to what fits the host's diet and
 * allergies, and the server checks every pick again.
 */
export function GroupPage({ code }: { code: string }) {
  const pid = useMemo(participantId, []);
  const [group, setGroup] = useState<PublicGroup | null>(null);
  const [name, setName] = useState(() => localStorage.getItem("twiggy-participant-name") ?? "");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setGroup(await api.group(code, pid));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load this group order.");
    }
  }, [code, pid]);

  useEffect(() => {
    void load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [load]);

  const add = async (dishId: string) => {
    if (!name.trim()) {
      setError("Add your name first, so the host knows who picked what.");
      return;
    }
    localStorage.setItem("twiggy-participant-name", name.trim());
    setBusy(dishId);
    setError(null);
    try {
      setGroup(await api.addGroupItem(code, { participant_id: pid, name: name.trim(), dish_id: dishId, quantity: 1 }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not add that dish.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (itemId: string) => {
    setBusy(itemId);
    try {
      await api.removeGroupItem(code, itemId, pid);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not remove that.");
    } finally {
      setBusy(null);
    }
  };

  const open = group?.status === "open";
  const q = query.trim().toLowerCase();
  const menu = (group?.menu ?? []).filter((d) => !q || d.name.toLowerCase().includes(q));
  const mine = group?.items.filter((i) => i.mine) ?? [];
  const total = group?.items.reduce((s, i) => s + i.line_total, 0) ?? 0;

  return (
    <main className="group-page">
      <header className="group-head">
        <div className="brand">
          <Logo />
          <span className="brand-name">Genie</span>
        </div>
      </header>

      {!group ? (
        <div className="panel group-intro">{error ?? "Loading the group order…"}</div>
      ) : (
        <div className="group-layout">
          <section className="group-main">
            <div className="hero-badge">
              <Users size={14} /> Group order
            </div>
            <h1>
              {group.host_name} is ordering from <span className="grad-text">{group.restaurant.name}</span>
            </h1>
            <p className="hero-sub">
              Pick what you'd like and {group.host_name} will add it to their order. {group.restaurant.cuisine}
              {group.restaurant.open_now ? "" : " · closed right now"}
            </p>
            {!open ? (
              <div className="panel closed-note">
                {group.status === "merged"
                  ? `${group.host_name} has collected everyone's picks. Thanks!`
                  : group.status === "expired"
                    ? "This group order link has expired."
                    : "This group order was closed by the host."}
              </div>
            ) : (
              <>
                <div className="group-controls">
                  <label className="field">
                    <span>Your name</span>
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. Ravi" autoComplete="given-name" />
                  </label>
                  <label className="field">
                    <span>Search the menu</span>
                    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="paneer, dosa, coffee…" />
                  </label>
                </div>
                <p className="rules">
                  <Shield size={15} /> {group.rules}
                </p>
                {error && <div className="error-text small">{error}</div>}
                <ul className="menu-list">
                  {menu.map((d) => (
                    <li key={d.dish_id} className="menu-item">
                      <span className={`dot ${d.veg_type === "nonveg" ? "nonveg" : "veg"}`} aria-hidden />
                      <div className="menu-item-text">
                        <span className="menu-item-name">{d.name}</span>
                        <span className="muted small">
                          ★ {d.rating} · {"🌶".repeat(Math.min(3, Math.max(0, Math.ceil(d.spice_level / 2)))) || "mild"}
                        </span>
                      </div>
                      <span className="menu-item-price">{rupees(d.price)}</span>
                      <button className="btn small" onClick={() => void add(d.dish_id)} disabled={busy !== null} aria-label={`Add ${d.name}`}>
                        <Plus size={14} /> Add
                      </button>
                    </li>
                  ))}
                  {menu.length === 0 && <li className="muted small">No dishes match.</li>}
                </ul>
              </>
            )}
          </section>

          <aside className="panel group-side">
            <div className="panel-title">Everyone's picks</div>
            {group.items.length === 0 ? (
              <p className="muted small">Nothing yet. Be the first!</p>
            ) : (
              <ul className="group-lines">
                {group.items.map((i) => (
                  <li key={i.item_id}>
                    <span className="who">{i.mine ? "You" : i.participant_name}</span>
                    <span className="what">
                      {i.name} × {i.quantity}
                    </span>
                    {i.mine && open ? (
                      <button className="link-btn" onClick={() => void remove(i.item_id)} disabled={busy !== null}>
                        Remove
                      </button>
                    ) : (
                      <span className="price">{rupees(i.line_total)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="total-row">
              <span>Group total</span>
              <strong>{rupees(total)}</strong>
            </div>
            <p className="muted small">
              {mine.length ? `You picked ${mine.length} dish${mine.length === 1 ? "" : "es"}. ` : ""}
              {group.host_name} reviews the bill and places the order.
            </p>
          </aside>
        </div>
      )}
    </main>
  );
}
