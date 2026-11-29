# LINE Login setup

The store remains usable for guest checkout before LINE Login is configured.
The account page shows that login is being prepared until both credentials exist.

## LINE Developers

1. Open https://developers.line.biz/console/ and select the store's existing provider (prefer the same provider as the official account).
2. Create a **LINE Login** channel for a **Web app**. This is separate from the Messaging API channel used for order notifications.
3. In the LINE Login settings, register this exact callback URL:
   `https://omar-standard-cafe.pages.dev/api/auth/line/callback`
4. Use `openid profile` permissions. Email permission is not requested by this implementation.
5. While the channel is in Developing mode, add tester accounts to the channel roles. After verifying login, switch the channel to Published for customers.

## Cloudflare Pages

In Workers & Pages → **omar-standard-cafe** (Pages) → Settings → Variables and Secrets, add these for **Production**:

| Variable | Value |
| --- | --- |
| `LINE_LOGIN_CHANNEL_ID` | The LINE Login channel's Channel ID |
| `LINE_LOGIN_CHANNEL_SECRET` | The LINE Login channel's Channel secret, stored as an encrypted secret |
| `LINE_LOGIN_CALLBACK_URL` | `https://omar-standard-cafe.pages.dev/api/auth/line/callback` |

Do not reuse `LINE_CHANNEL_ACCESS_TOKEN` or publish the Channel secret in source code, a URL, or chat.
Redeploy the latest production commit after setting variables. Existing DB, LINE notification, and admin settings should be retained.

## Verify

1. Visit https://omar-standard-cafe.pages.dev/account and log in with a permitted test LINE account.
2. Confirm the member display name appears and the order history is empty initially.
3. Place a deliberate test order while logged in; confirm all items and the total appear in My Orders. Order submission retries using the same idempotency key must not create another order.
4. Sign out. Confirm order history is no longer available. Sign in with a different test account and verify it cannot see the first account's orders.
5. Remove the deliberate test order using the admin's recoverable deletion and confirm it disappears from active member history. Restore it and confirm it returns.

New member tables are created automatically in the bound D1 database. No manual migration is required.
Historical guest orders are never linked by matching a name, phone number, or unverified email.
Deleted orders retain their member ownership link so restoration returns the order to its original member.
The existing store schema has no authoritative payment or shipment status fields, so My Orders shows receipt of the order, payment method and shipping method without inventing settlement or delivery states.
