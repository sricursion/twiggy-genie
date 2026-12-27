import allergenData from '@/data/allergens.json';
import type { Profile } from '@/lib/policy';
import { label } from './api';

const DIETS = [['veg', 'Vegetarian'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'], ['nonveg', 'Non-vegetarian']];
const TAGS = allergenData.tags.map((t) => t.tag);

/** Diet, allergies, city, address and budget. Shared by sign-up and the profile dialog. */
export function ProfileFields({ cities, user }: { cities: string[]; user?: Profile }) {
  return (
    <>
      <fieldset>
        <legend>Diet</legend>
        <div className="choices">
          {DIETS.map(([value, text]) => (
            <label key={value} className="choice">
              <input type="radio" name="diet" value={value} defaultChecked={(user?.diet ?? 'veg') === value} /> {text}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Allergies</legend>
        <div className="choices">
          {TAGS.map((tag) => (
            <label key={tag} className="choice">
              <input type="checkbox" name="allergens" value={tag} defaultChecked={user?.allergens.includes(tag)} /> {label(tag)}
            </label>
          ))}
        </div>
        <input name="other" aria-label="Other allergies" placeholder="Anything else, separated by commas" defaultValue={user?.other_allergens.join(', ')} />
      </fieldset>
      <div className="row">
        <label className="field">City
          <select name="city" defaultValue={user?.city ?? 'Bengaluru'}>
            {cities.map((city) => <option key={city}>{city}</option>)}
          </select>
        </label>
        <label className="field">Budget per order (₹)
          <input name="budget" type="number" min={1} max={100000} step={1} placeholder="No limit" defaultValue={user ? user.budget ?? '' : 500} />
        </label>
      </div>
      <label className="field">Delivery address
        <input name="address" autoComplete="street-address" maxLength={200} placeholder="Flat, street, area" defaultValue={user?.address} />
      </label>
    </>
  );
}

export function readProfile(form: HTMLFormElement) {
  const data = new FormData(form);
  return {
    diet: data.get('diet'),
    allergens: [...data.getAll('allergens').map(String), ...String(data.get('other') ?? '').split(',').map((s) => s.trim()).filter(Boolean)],
    city: data.get('city'),
    address: data.get('address'),
    budget: data.get('budget') || null,
  };
}
