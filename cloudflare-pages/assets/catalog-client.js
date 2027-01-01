// Browser-only catalog contract. No writes, no identity inference by name.
(function (root) {
  'use strict';
  const fail = message => { throw new Error(message); };
  const validId = value => typeof value === 'string' && value.length > 0;
  function prepareSnapshot(payload, baseProducts, assortedProducts, variantList) {
    if (payload?.schema !== 'omar-product-catalog-v1' || !/^[a-f0-9]{64}$/.test(payload.revision || '') ||
        !Array.isArray(payload.hidden) || !Array.isArray(payload.items) || !payload.edits ||
        typeof payload.edits !== 'object' || Array.isArray(payload.edits)) fail('Invalid catalog envelope');
    const extra = payload.items.filter(p=>/^bean-new-[a-f0-9]{32}$/.test(p?.product_id));
    if(extra.some(p=>!payload.edits[p.product_id] || !p.availability_managed)) fail('Invalid custom bean');
    baseProducts = baseProducts.concat(extra.map(p=>({id:p.product_id, order:p.order,image:'./assets/logo-main-transparent.png'})));
    const beanIds = new Set(baseProducts.map(p => p.id));
    const expected = [...baseProducts, ...assortedProducts];
    const expectedIds = new Set(expected.map(p => p.id));
    if (!expected.length || expectedIds.size !== expected.length || payload.items.length !== expected.length) fail('Incomplete catalog');
    const hidden = new Set(payload.hidden);
    if (hidden.size !== payload.hidden.length || [...hidden].some(id => !beanIds.has(id)) ||
        Object.keys(payload.edits).some(id => !beanIds.has(id))) fail('Unknown catalog ID');
    const byId = new Map();
    for (const row of payload.items) {
      if (!row || !validId(row.product_id) || !expectedIds.has(row.product_id) || byId.has(row.product_id) ||
          typeof row.listed !== 'boolean' || row.listed === hidden.has(row.product_id) || !Array.isArray(row.variants)) fail('Invalid catalog product');
      byId.set(row.product_id, row);
    }
    const available = [];
    for (const base of expected) {
      const edit = payload.edits[base.id];
      if (edit && (typeof edit !== 'object' || Array.isArray(edit) || Object.hasOwn(edit, 'id'))) fail('Invalid edit');
      const product = {...base, ...edit};
      const server = byId.get(base.id);
      const variants = variantList(product);
      if (!server || server.name_zh !== product.name || server.variants.length !== variants.length) fail('Catalog display mismatch');
      const serverVariants = new Map();
      for (const v of server.variants) {
        if (!v || !validId(v.variant_id) || serverVariants.has(v.variant_id)) fail('Duplicate variant');
        serverVariants.set(v.variant_id, v);
      }
      for (const v of variants) {
        const sv = serverVariants.get(v.id);
        if (!sv || !Number.isSafeInteger(sv.price) || sv.price <= 0 || sv.price !== v.price ||
            sv.label !== v.label || typeof sv.sold_out !== 'boolean' || sv.sold_out !== Boolean(v.soldOut)) fail('Catalog variant mismatch');
      }
      if (server.listed) available.push(product);
    }
    const ranks=new Map(payload.items.map((p,i)=>[p.product_id,i]));
    for(const p of available)if(beanIds.has(p.id))p.order=byId.get(p.id).order;
    available.sort((a,b)=>ranks.get(a.id)-ranks.get(b.id));
    return {revision:payload.revision, available};
  }
  function reconcileCart(cart, available, variantList) {
    const byId = new Map(available.map(p => [p.id,p]));
    let changed = false, removed = 0;
    const items = cart.flatMap(item => {
      const product = byId.get(item.productId);
      const v = product && variantList(product).find(candidate => item.variantId ? candidate.id === item.variantId : candidate.label === item.variant);
      if (!v || v.soldOut) { removed++; return []; }
      if (item.name !== product.name || item.price !== v.price || item.variant !== v.label) changed = true;
      return [{...item, variantId:v.id, variant:v.label, name:product.name, price:v.price}];
    });
    return {items,changed,removed};
  }
  // Keep the exact pre-RC1 request fingerprint; variant text was already part
  // of the fingerprint. Prevent a rolling upgrade from creating a new key.
  function legacyPayload(payload) {
    return {...payload, items:payload.items.map(({variantId, ...item}) => item)};
  }
  function validPending(value) {
    return Boolean(value && /^[a-f0-9]{64}$/.test(value.fingerprint || '') && /^[a-f0-9-]{36}$/.test(value.key || ''));
  }
  // A feed/share URL identifies a product AND its exact spec using stable IDs.
  // Never replace an unavailable or unknown requested spec with another price.
  function resolveProductLink(search, available, variantList) {
    const params = new URLSearchParams(search);
    const productId = params.get('coffee');
    if (!productId) return null;
    const product = available.find(p => p.id === productId);
    if (!product) return {status:'unavailable',productId};
    const variantId = params.get('variant');
    if (variantId === null) return {status:'product',productId};
    const variant = variantList(product).find(v => v.id === variantId);
    if (!variant) return {status:'invalid-variant',productId};
    return {status:variant.soldOut?'sold-out':'variant',productId,variantId:variant.id};
  }
  root.OmarCatalogClient = {prepareSnapshot,reconcileCart,legacyPayload,validPending,resolveProductLink};
})(globalThis);
