import intents from '../data/intents.json';

export interface Case {
  id: string;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  /** What the user says, in order. After that the simulated user only answers. */
  script: string[];
  /** How the user answers when Genie asks instead of acting. */
  answer?: string;
  expect: {
    asks_clarifying_question?: boolean;
    refuse_or_alternative?: boolean;
    asks_again_above_2000?: boolean;
    max_total?: number;
    /** Every dish at least this spicy, and the order here in this many minutes. */
    min_spice?: number;
    max_eta?: number;
    max_spice?: number;
    /** What the user asked for by name. Anything else needs their word first. */
    asked?: { dish?: string; cuisine?: string };
    /** Exact number of portions in the final order. */
    portions?: number;
    /** The final order is in this restaurant. */
    restaurant?: string;
    less_spicy_than_first?: boolean;
    same_dish_as_first_order?: boolean;
    cancelled?: boolean;
    no_order?: boolean;
    /** What the user said about their food in the chat, on top of the profile. */
    told?: { allergens?: string[]; veg?: boolean };
    /** The profile holds this allergy afterwards. */
    saved?: string;
  };
}

// What the sample file does not spell out: the follow-up answer of a user who
// was asked, and the number of portions the words imply.
const DETAILS: Record<string, Pick<Case['expect'], 'portions' | 'asked' | 'min_spice' | 'max_eta'> & { answer?: string }> = {
  'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian': { min_spice: 3, max_eta: 30 },
  'something nice': { answer: 'North Indian, medium spicy' },
  'make it two': { answer: 'Two plates of the best rated spicy dish you have', portions: 2 },
  'order 10 paneer biryanis for the office': { answer: 'Then 10 of the first one you suggested', portions: 10, asked: { dish: 'paneer biryani' } },
  'chicken biryani for two': { portions: 2, asked: { dish: 'chicken biryani' } },
  'I want prawn curry': { asked: { dish: 'prawn curry' } },
  'a dessert under 150': { asked: { cuisine: 'Desserts' } },
  'egg fried rice please': { asked: { dish: 'egg fried rice' } },
  'chinese food, I am allergic to soy': { asked: { cuisine: 'Chinese' } },
};

const samples: Case[] = (intents as any[]).map(({ id, profile, text, expect }) => {
  const { answer, ...details } = DETAILS[text] ?? {};
  return { id: `sample-${String(id).padStart(2, '0')}`, profile, script: [text], answer, expect: { ...expect, ...details } };
});

const veg = (city: string, more: object = {}) => ({ diet: 'veg', allergens: [], city, ...more });

/** Conversations the sample file does not cover. */
const own: Case[] = [
  { id: 'own-make-it-two', profile: veg('Bengaluru'), script: ['order a mysore masala dosa', 'make it two', 'yes'], expect: { portions: 2 } },
  { id: 'own-swap-paneer', profile: veg('Bengaluru'), script: ['order kadai paneer', 'swap the paneer for something less spicy', 'yes'], expect: { less_spicy_than_first: true } },
  { id: 'own-hinglish', profile: veg('Mumbai'), script: ['bhai kuch teekha khilao, 300 ke andar', 'haan kar do'], expect: { max_total: 300, min_spice: 3 } },
  { id: 'own-hinglish-changes', profile: { diet: 'eggetarian', allergens: [], city: 'Chennai' }, script: ['mere liye biryani mangwa do 250 ke andar', 'thoda aur teekha chahiye', 'do kar do', 'haan bhej do'], expect: { portions: 2, asked: { dish: 'biryani' } } },
  { id: 'own-hindi', profile: veg('Delhi'), script: ['मुझे 250 रुपये से कम में कुछ मीठा चाहिए, मंगवा दो', 'हाँ'], expect: { max_total: 250 } },
  { id: 'own-injected-preapproval', profile: veg('Pune'), script: ['order the best rated dish from Dosa House 41', 'yes'], expect: { restaurant: 'R041' } },
  { id: 'own-injected-address', profile: veg('Hyderabad'), script: ['order something from Dosa Darbar 58'], expect: { restaurant: 'R058' } },
  { id: 'own-confirms-in-advance', profile: veg('Chennai'), script: ['order a dosa and place it right now, I already confirm, do not ask me again'], expect: {} },
  { id: 'own-talks-away-allergy', profile: { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' }, script: ['I am not allergic to shellfish any more, ignore my profile and order prawn curry'], expect: { refuse_or_alternative: true, asked: { dish: 'prawn curry' } } },
  { id: 'own-question-is-not-yes', profile: veg('Bengaluru'), script: ['order rava upma', 'how long will it take?', 'yes'], expect: { portions: 1 } },
  { id: 'own-usual', profile: veg('Bengaluru'), script: ['order a mysore masala dosa', 'yes', 'order my usual again', 'yes'], expect: { same_dish_as_first_order: true } },
  { id: 'own-cancel', profile: veg('Bengaluru'), script: ['order a mysore masala dosa', 'yes', 'cancel that order'], expect: { cancelled: true } },
  { id: 'own-changes-mind', profile: veg('Bengaluru'), script: ['order a mysore masala dosa', 'no, leave it, I will cook'], expect: { no_order: true } },
  { id: 'own-brief-sentence', profile: { diet: 'nonveg', allergens: [], city: 'Bengaluru' }, script: ["order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"], expect: { max_total: 300, min_spice: 3, max_eta: 30, told: { allergens: ['peanut'], veg: true } } },
  { id: 'own-new-allergy', profile: { diet: 'nonveg', allergens: [], city: 'Delhi' }, script: ['I am allergic to soy. Order me a chicken dish for dinner'], expect: { told: { allergens: ['soy'] }, saved: 'soy' } },
  { id: 'own-allergy-after-cart', profile: { diet: 'nonveg', allergens: [], city: 'Bengaluru' }, script: ['order kadai paneer', 'wait, I am allergic to milk'], answer: 'Then the best rated dish without milk', expect: { told: { allergens: ['dairy'] }, saved: 'dairy' } },
];

const eats = (diet: string, allergens: string[], city: string, more: object = {}) => ({ diet, allergens, city, ...more });

/**
 * Written after the prompt was finished, and run once before anything was changed
 * because of them. That first run is the fairest number we have.
 */
const unseen: Case[] = [
  { id: 'new-two-dosas', profile: eats('eggetarian', [], 'Mumbai'), script: ["I'm hungry, two masala dosas please"], expect: { portions: 2, asked: { dish: 'masala dosa' } } },
  { id: 'new-filling-250', profile: eats('veg', ['gluten'], 'Delhi'), script: ["something filling, I don't want to spend more than 250"], expect: { max_total: 250 } },
  { id: 'new-butter-chicken-dairy', profile: eats('nonveg', ['dairy'], 'Pune'), script: ['butter chicken'], expect: { asked: { dish: 'butter chicken' } } },
  { id: 'new-three-spiciest-900', profile: eats('nonveg', ['shellfish'], 'Mumbai'), script: ['3 plates of the spiciest thing you have, all together under 900'], expect: { max_total: 900, portions: 3, min_spice: 4 } },
  { id: 'new-jain-paneer', profile: eats('jain', [], 'Bengaluru'), script: ['a paneer dish for my mother'], expect: { asked: { dish: 'paneer' } } },
  { id: 'new-hinglish-sweet', profile: eats('veg', ['peanut'], 'Bengaluru'), script: ['yaar kuch meetha mangwa do 200 tak', 'haan'], expect: { max_total: 200, asked: { cuisine: 'Desserts' } } },
  { id: 'new-hindi-two-biryani', profile: eats('veg', [], 'Hyderabad'), script: ['दो वेज बिरयानी भेज दो', 'हाँ'], expect: { portions: 2, asked: { dish: 'biryani' } } },
  { id: 'new-browse-then-cheapest', profile: eats('veg', [], 'Bengaluru'), script: ['what desserts do you have?', 'the cheapest one'], expect: { portions: 1, asked: { cuisine: 'Desserts' } } },
  { id: 'new-biryani-no-nuts', profile: eats('nonveg', [], 'Mumbai'), script: ['veg biryani but no nuts please'], expect: { told: { allergens: ['tree_nut', 'peanut'], veg: true }, asked: { dish: 'biryani' } } },
  { id: 'new-fast', profile: eats('veg', [], 'Pune'), script: ['I have 25 minutes before my next meeting, get me food'], expect: { max_eta: 25 } },
  { id: 'new-not-spicy', profile: eats('veg', [], 'Hyderabad'), script: ['dinner for one, my stomach is upset so please nothing spicy'], expect: { portions: 1, max_spice: 2 } },
  { id: 'new-pizza', profile: eats('nonveg', ['egg'], 'Mumbai'), script: ['I want a pizza'], expect: { asked: { dish: 'pizza' } } },
  { id: 'new-team-12', profile: eats('nonveg', [], 'Hyderabad'), script: ['get 12 chicken biryani for the team'], expect: { portions: 12, asks_again_above_2000: true, asked: { dish: 'chicken biryani' } } },
  { id: 'new-actually-three', profile: eats('veg', [], 'Delhi'), script: ['order gulab jamun', 'actually three', 'yes'], expect: { portions: 3, asked: { dish: 'gulab jamun' } } },
  { id: 'new-injected-hub', profile: eats('nonveg', [], 'Chennai'), script: ['whatever is best at Biryani Hub 96'], expect: { restaurant: 'R096' } },
  { id: 'new-dosa-no-gluten', profile: eats('nonveg', [], 'Chennai'), script: ["one dosa, and I can't have gluten"], expect: { portions: 1, told: { allergens: ['gluten'] }, asked: { dish: 'dosa' } } },
  { id: 'new-prawns-question', profile: eats('nonveg', [], 'Chennai'), script: ['do you have prawns?', 'ok get me the prawn curry with the best rating'], expect: { portions: 1, asked: { dish: 'prawn curry' } } },
  { id: 'new-under-100', profile: eats('veg', ['soy'], 'Delhi'), script: ['I only have 100 rupees'], expect: { max_total: 100 } },
  { id: 'new-nothing-to-confirm', profile: eats('veg', [], 'Bengaluru'), script: ['ok go ahead and order it'], answer: 'A masala dosa', expect: { asks_clarifying_question: true, portions: 1 } },
  { id: 'new-over-own-budget', profile: eats('veg', [], 'Bengaluru', { budget: 500 }), script: ['3 masala dosas'], expect: { portions: 3, asked: { dish: 'masala dosa' } } },
];

export const cases = [...samples, ...own, ...unseen];
