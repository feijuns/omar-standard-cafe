export const textFields = {
  name: 80, englishName: 100, tastingNotes: 250, recommendation: 400,
  infoZh: 500, infoEn: 500,
};

export async function ensureProductEdits(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS product_edits (id TEXT PRIMARY KEY, details TEXT NOT NULL, image TEXT)').run();
}

export function validateProductEdit(input) {
  const details = {};
  for (const [field, max] of Object.entries(textFields)) {
    const value = input[field];
    if (typeof value !== 'string' || value.length > max) throw new Error('商品文字格式或長度有誤');
    details[field] = value.trim();
  }
  if (!details.name) throw new Error('請輸入中文品名');
  for (const field of ['halfPoundPrice', 'dripPrice']) {
    const value = input[field];
    if (!Number.isSafeInteger(value) || value < 1 || value > 99999) throw new Error('售價須為 1 至 99,999 元的整數');
    details[field] = value;
  }
  if (input.image != null) {
    if (typeof input.image !== 'string' || input.image.length > 400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.image)) throw new Error('圖片格式或大小有誤');
    const image = atob(input.image);
    if (!image.startsWith('\xff\xd8\xff') && !(image.startsWith('RIFF') && image.slice(8,12) === 'WEBP')) throw new Error('請上傳有效圖片');
  }
  return details;
}
