export const initiallyHidden = ['bean-01', 'bean-07', 'bean-11'];

export function isBeanId(id) {
  return typeof id === 'string' && /^bean-(0[1-9]|1[0-9]|2[0-6]|new-[a-f0-9]{32})$/.test(id);
}

export async function ensureAvailability(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS product_availability (product_id TEXT PRIMARY KEY, listed INTEGER NOT NULL)').run();
}

export async function hiddenBeans(db) {
  await ensureAvailability(db);
  const { results } = await db.prepare('SELECT product_id, listed FROM product_availability').all();
  const hidden = new Set(initiallyHidden);
  for (const row of results) {
    if (row.listed) hidden.delete(row.product_id);
    else hidden.add(row.product_id);
  }
  return hidden;
}
