import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Me } from "../api";
import { ProfileFields, toProfileBody, type ProfileDraft } from "./ProfileFields";

interface Props {
  me: Me;
  onClose: () => void;
  onSaved: () => void;
}

export function SettingsDialog({ me, onClose, onSaved }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [profile, setProfile] = useState<ProfileDraft>({
    diet: me.profile.diet,
    allergens: me.profile.allergens,
    city: me.profile.city,
    budget: me.profile.budget ? String(me.profile.budget) : "",
    // The default address is shown as the placeholder, not as text to edit.
    address: me.profile.address.text === `${me.profile.city} city centre` ? "" : me.profile.address.text,
  });
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.updateProfile(toProfileBody(profile));
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const makeToken = async () => {
    try {
      setToken((await api.createToken("MCP client")).token);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not create a token.");
    }
  };

  const mcpUrl = `${window.location.origin}/mcp`;
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="settings-title">
      <h2 id="settings-title">Your profile</h2>
      <p className="muted small">Genie and every MCP client use this. Saving starts a fresh chat so Genie picks up the change.</p>
      <ProfileFields value={profile} onChange={setProfile} />
      {error && <div className="error-text">{error}</div>}
      <div className="card-actions">
        <button className="btn primary" onClick={save} disabled={busy}>
          Save
        </button>
        <button className="btn" onClick={() => ref.current?.close()}>
          Close
        </button>
      </div>

      <hr />
      <h3>Order from any AI assistant</h3>
      <p className="muted small">
        Twiggy is an MCP server at <code>{mcpUrl}</code>. Create a token and add it to Claude, Cursor or any MCP client.
      </p>
      {token ? (
        <>
          <p className="small">Copy it now; it won't be shown again.</p>
          <pre className="token">{`claude mcp add --transport http twiggy ${mcpUrl} \\\n  --header "Authorization: Bearer ${token}"`}</pre>
        </>
      ) : (
        <button className="btn" onClick={makeToken}>
          Create MCP token
        </button>
      )}
    </dialog>
  );
}
