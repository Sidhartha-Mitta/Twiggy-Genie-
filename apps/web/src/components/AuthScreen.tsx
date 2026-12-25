import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { Check, Logo, Shield, Sparkle } from "./Icons";
import { defaultProfile, ProfileFields, toProfileBody, type ProfileDraft } from "./ProfileFields";

type Mode = "demo" | "login" | "signup";

export function AuthScreen({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<Mode>("demo");
  const [profile, setProfile] = useState<ProfileDraft>(defaultProfile);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "demo") await api.demo(toProfileBody(profile));
      else if (mode === "login") await api.login(email, password);
      else await api.signup({ email, password, name, profile: toProfileBody(profile) });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <div className="auth-intro">
        <div className="brand big">
          <Logo size={44} />
          <span>
            Genie <span className="by">by Twiggy</span>
          </span>
        </div>
        <h1>
          Food, ordered by <span className="grad-text">conversation</span>.
        </h1>
        <p>Tell Genie what you feel like eating. It knows your diet and allergies, and never orders without your yes.</p>
        <ul className="features">
          <li>
            <Shield size={18} /> Allergens and diet enforced in code, not just the prompt
          </li>
          <li>
            <Check size={18} /> Shows you the bill and waits for your yes
          </li>
          <li>
            <Sparkle size={18} /> English or Hinglish, multi-turn edits, live tracking
          </li>
        </ul>
      </div>
      <div className="auth-card">
        <div className="tabs" role="tablist">
          {(["demo", "login", "signup"] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>
              {{ demo: "Try it", login: "Sign in", signup: "Create account" }[m]}
            </button>
          ))}
        </div>
        <form onSubmit={submit} className="form">
          {mode !== "demo" && (
            <>
              {mode === "signup" && (
                <label className="field">
                  <span>Name</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
                </label>
              )}
              <label className="field">
                <span>Email</span>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
              </label>
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={mode === "signup" ? 8 : 1}
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                />
              </label>
            </>
          )}
          {mode !== "login" && <ProfileFields value={profile} onChange={setProfile} />}
          {error && <div className="error-text">{error}</div>}
          <button className="btn primary wide" disabled={busy}>
            {busy ? "One moment…" : { demo: "Start ordering", login: "Sign in", signup: "Create account" }[mode]}
          </button>
          {mode === "demo" && <p className="muted small">Creates a throwaway guest account with this profile. No email needed.</p>}
        </form>
      </div>
    </main>
  );
}
