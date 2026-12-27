/** The square mark printed on Indian menus: green dot, or brown triangle for meat. Egg gets its own colour. */
export function VegMark({ type }: { type: 'veg' | 'egg' | 'nonveg' }) {
  const title = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' }[type];
  return (
    <svg className={`mark ${type}`} viewBox="0 0 16 16" role="img" aria-label={title}>
      <title>{title}</title>
      <rect x="1" y="1" width="14" height="14" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {type === 'nonveg' ? <path d="M8 4l4.2 7.6H3.8z" fill="currentColor" /> : <circle cx="8" cy="8" r="3.6" fill="currentColor" />}
    </svg>
  );
}
