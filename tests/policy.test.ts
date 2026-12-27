import { expect, it } from 'vitest';
import dishes from '../data/dishes.json';
import { checkDish, type Diet, type Dish } from '../lib/policy';
import { parseAllergens } from '../lib/profile';
import { words } from '../lib/text';

// A second, separately written statement of the rules, checked against every
// dish in the dataset for every diet and allergen.
function mayEat(dish: Dish, diet: Diet, allergen: string): boolean {
  if (dish.allergens.some((a) => a === allergen)) return false;
  switch (diet) {
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'veg': return dish.veg_type === 'veg';
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'nonveg': return true;
  }
}

it('agrees with the plain rules for every dish, diet and allergen', () => {
  let checked = 0;
  for (const dish of dishes as Dish[]) {
    for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as Diet[]) {
      for (const allergen of ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish', 'unlisted']) {
        const allowed = checkDish(dish, { diet, allergens: [allergen], other_allergens: [] }).length === 0;
        if (allowed !== mayEat(dish, diet, allergen)) throw new Error(`${dish.id} ${diet} ${allergen}`);
        checked++;
      }
    }
  }
  expect(checked).toBe(3000 * 4 * 8);
});

// The rules trust the tags, so the tags have to be right. This fails if a dish
// says "paneer" or "prawn" in its name and the matching tag is missing.
it('finds no dish whose name contradicts its allergen or veg tags', () => {
  const wrong = (dishes as Dish[]).filter((dish) => words(dish.name).some((word) => {
    const { allergens } = parseAllergens([word]);
    return (allergens.length > 0 && !allergens.some((tag) => dish.allergens.includes(tag)))
      || (/^(chicken|mutton|fish|prawn|crab|rogan)$/.test(word) && dish.veg_type !== 'nonveg');
  }));
  expect(wrong.map((d) => `${d.id} ${d.name}`)).toEqual([]);
});
