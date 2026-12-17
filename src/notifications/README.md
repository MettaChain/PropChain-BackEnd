# Notifications Module

Handles in-app notifications and multi-channel delivery (WebSocket, email, SMS) with user preference checks.

**Base route:** `/api/notifications` (JWT protected)

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/ws-ticket` | Issue a short-lived WebSocket handshake ticket (session-bound) |
| `GET` | `/` | List current user's notifications (latest 50) |
| `GET` | `/unread-count` | Count unread notifications |
| `PATCH` | `/:id/read` | Mark one notification as read |
| `PATCH` | `/read-all` | Mark all notifications as read |
| `DELETE` | `/:id` | Delete a notification |

## Channels

- **In-app (DB):** `NotificationsService.sendNotification()` creates a `Notification` record (`PENDING` initially).
- **WebSocket (real-time):** `NotificationsGateway.sendToUser()` pushes the notification to connected user sockets. On success, status is updated to `DELIVERED`.
- **Email:** used for transaction status updates via `EmailService.sendTransactionStatusEmail(...)` when user preferences allow.
- **SMS:** used for transaction updates via `SmsService.sendSms(...)` when preferences allow and the user has a phone number.
- **Push/FCM (partial):** if `user.fcmToken` exists the service logs intent to send; Firebase Admin send is not wired in this code path yet.

## Templates and message content

- **Transaction status (email):** sent by `EmailService` with context (transactionId, property title/address, buyer/seller names, amount, dates, blockchain hash, cancellation reason) from `handleTransactionUpdate()`.
- **In-app notification:** `title`, `message`, `type`, `metadata` (e.g. `TRANSACTION_UPDATE` with transaction status/id).
- **SMS:** plain-text message (currently transaction status summary).

Auth-related emails (e.g. verification) are sent by `AuthService`/`EmailService` using email templates (see `src/email/`).

## Preference and delivery rules

`handleTransactionUpdate(transactionId)` loads transaction + buyer/seller + preferences and:
- uses stored user preferences, or defaults (`emailNotifications=true`, `inAppNotifications=true`, `smsNotifications=false`, `pushNotifications=false`, quiet hours off)
- evaluates delivery per channel with `shouldDeliverNotificationFromPrefs(...)`
- sends enabled channels in parallel (`Promise.all`)

## Delivery failure handling

- **WebSocket delivery:** returns boolean; notification is marked `DELIVERED` only when a socket delivery succeeds.
- **Pending delivery:** `deliverPending(userId)` fetches pending notifications and attempts resend over WebSocket; successfully delivered IDs are tracked for batch status update.
- **Email send failures:** callers (e.g. auth verification email) catch/log errors so the main flow can respond safely; notification channels are preference-gated to avoid unnecessary sends.
- **Unauthorized access:** mark/delete operations verify notification ownership before mutating.

## WebSocket auth (ticket flow)

Clients exchange a JWT-authenticated session for a short-lived WS ticket via `POST /notifications/ws-ticket` (uses `WsTicketService` and device fingerprint). Use the ticket for the WS handshake instead of long-lived browser tokens.

## Example

```bash
# Get unread count
curl -H "Authorization: Bearer <TOKEN>" \
  http://localhost:3000/api/notifications/unread-count

# Issue WS ticket
curl -X POST -H "Authorization: Bearer <TOKEN>" \
  http://localhost:3000/api/notifications/ws-ticket
```
