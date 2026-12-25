import { ALLERGENS, CITIES, DIETS } from "../api";

export interface ProfileDraft {
  diet: string;
  allergens: string[];
  city: string;
  budget: string;
  /** Delivery address; empty means the city centre. */
  address: string;
  /** Only an address the user typed is sent, so a city change alone resets it to the new centre. */
  addressEdited?: boolean;
}

export const defaultProfile: ProfileDraft = { diet: "veg", allergens: [], city: "Bengaluru", budget: "500", address: "" };

export const toProfileBody = (p: ProfileDraft) => ({
  diet: p.diet,
  allergens: p.allergens,
  city: p.city,
  budget: p.budget.trim() ? Number(p.budget) : null,
  ...(p.addressEdited && p.address.trim().length >= 3 ? { address_text: p.address.trim() } : {}),
});

const label = (a: string) => a.replace("_", " ");

export function ProfileFields({ value, onChange }: { value: ProfileDraft; onChange: (p: ProfileDraft) => void }) {
  const toggle = (a: string) =>
    onChange({ ...value, allergens: value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] });
  return (
    <>
      <fieldset className="field">
        <legend>Diet</legend>
        <div className="seg">
          {DIETS.map((d) => (
            <button type="button" key={d.id} className={value.diet === d.id ? "on" : ""} onClick={() => onChange({ ...value, diet: d.id })} aria-pressed={value.diet === d.id}>
              {d.label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="field">
        <legend>Allergies</legend>
        <div className="chips">
          {ALLERGENS.map((a) => (
            <button type="button" key={a} className={`chip ${value.allergens.includes(a) ? "on" : ""}`} onClick={() => toggle(a)} aria-pressed={value.allergens.includes(a)}>
              {label(a)}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="row2">
        <label className="field">
          <span>City</span>
          <select value={value.city} onChange={(e) => onChange({ ...value, city: e.target.value })}>
            {CITIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Budget per order (₹)</span>
          <input inputMode="numeric" value={value.budget} onChange={(e) => onChange({ ...value, budget: e.target.value.replace(/\D/g, "") })} placeholder="e.g. 500" />
        </label>
      </div>
      <label className="field">
        <span>Delivery address (optional)</span>
        <input
          value={value.address}
          onChange={(e) => onChange({ ...value, address: e.target.value, addressEdited: true })}
          placeholder={`e.g. 12 MG Road, ${value.city}. Blank = ${value.city} city centre`}
          maxLength={200}
          autoComplete="street-address"
        />
      </label>
    </>
  );
}
