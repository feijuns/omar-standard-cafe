# Catalog consumer connection (2026-12-08)
Existing public source: GET https://omar-standard-cafe.pages.dev/api/products.
The response preserves schema omar-product-catalog-v1, revision, hidden, edits, items.
It adds pos_bindings (omar-pos-bindings-v1) for the reviewed deployed POS DEFAULT_BEANS seed only.
Browser CORS is limited to the exact existing POS and Hub origins, without credentials or write methods.
This is not authentication; the catalog remains public. No order, customer or inventory data is added.

Consumers must use product_id + variant_id and validate the full snapshot before enabling new sale selections. 
Resolve the POS seed by pos_bean_id and exact POS type/format using pos_bindings.variants. The mapping must be verified against actual local/imported POS IDs before use. Unknown/ambiguous IDs are not silently guessed. Handbrew stays a POS-only format and is not a web variant.
A name change or relisting never changes the fixed binding. Preserve existing history and local POS-only products. A failed refresh is not a successful empty list. Never delete local product records or rewrite order snapshots.
Hub IDs and actual imported/local POS IDs are still unverified. This release provides the website-side contract, not a deployed POS/Hub consumer update.
