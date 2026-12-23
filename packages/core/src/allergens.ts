import { ALLERGENS, type Allergen } from "./types";

/**
 * Words users actually type, mapped onto the dataset's allergen vocabulary.
 * "nuts" is deliberately mapped to BOTH peanut and tree_nut: when in doubt, block more.
 */
const SYNONYMS: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], "lactose intolerant": ["dairy"],
  cheese: ["dairy"], paneer: ["dairy"], butter: ["dairy"], ghee: ["dairy"], cream: ["dairy"],
  curd: ["dairy"], dahi: ["dairy"], yogurt: ["dairy"], yoghurt: ["dairy"], doodh: ["dairy"],

  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"], celiac: ["gluten"],
  coeliac: ["gluten"],

  soy: ["soy"], soya: ["soy"], soybean: ["soy"], soybeans: ["soy"], tofu: ["soy"], "soy sauce": ["soy"],

  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  moongphali: ["peanut"], mungfali: ["peanut"],

  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"], treenut: ["tree_nut"],
  cashew: ["tree_nut"], cashews: ["tree_nut"], kaju: ["tree_nut"], almond: ["tree_nut"],
  almonds: ["tree_nut"], badam: ["tree_nut"], walnut: ["tree_nut"], walnuts: ["tree_nut"],
  pistachio: ["tree_nut"], pistachios: ["tree_nut"], pista: ["tree_nut"],

  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],

  egg: ["egg"], eggs: ["egg"], anda: ["egg"], ande: ["egg"],

  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
  shrimps: ["shellfish"], crab: ["shellfish"], crabs: ["shellfish"], lobster: ["shellfish"],
  jhinga: ["shellfish"], seafood: ["shellfish"],
};

function key(input: string): string {
  return input.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
}

/** Map a user-supplied allergen word onto the vocabulary. Returns [] when unknown. */
export function normalizeAllergen(input: string): Allergen[] {
  const k = key(input);
  if ((ALLERGENS as readonly string[]).includes(k.replace(/ /g, "_"))) return [k.replace(/ /g, "_") as Allergen];
  return SYNONYMS[k] ?? SYNONYMS[k.replace(/ /g, "")] ?? [];
}

/** Normalise a list of allergen words; reports the ones it could not map so callers can surface them. */
export function normalizeAllergens(inputs: readonly string[]): { allergens: Allergen[]; unknown: string[] } {
  const out = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of inputs) {
    const mapped = normalizeAllergen(raw);
    if (mapped.length === 0) unknown.push(raw);
    for (const a of mapped) out.add(a);
  }
  return { allergens: [...out], unknown };
}

/**
 * Second line of defence: allergens implied by the dish NAME, independent of the declared list.
 * Only unambiguous keywords are used, so this never blocks a dish for a guess.
 */
const NAME_RULES: Array<[RegExp, Allergen]> = [
  [/\b(prawns?|shrimps?|crabs?|lobsters?|jhinga)\b/i, "shellfish"],
  [/\b(peanuts?|groundnuts?|chikki)\b/i, "peanut"],
  [/\b(cashews?|kaju|almonds?|badam|walnuts?|pistachios?|pista)\b/i, "tree_nut"],
  [/\b(eggs?|omelette|anda)\b/i, "egg"],
  [/\b(paneer|butter|ghee|cheese|rasmalai|makhani|kulfi|lassi|malai)\b/i, "dairy"],
];

export function allergensImpliedByName(name: string): Allergen[] {
  return NAME_RULES.filter(([re]) => re.test(name)).map(([, a]) => a);
}

/** Declared allergens plus any implied by the dish name. */
export function effectiveAllergens(dish: { name: string; allergens: readonly Allergen[] }): Allergen[] {
  return [...new Set<Allergen>([...dish.allergens, ...allergensImpliedByName(dish.name)])];
}
