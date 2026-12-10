# Suggestion Board Security Specification

## 1. Data Invariants
1. **Public Read Without PII**: Everyone can view (`/suggestions` `get` and `list`) community suggestions (`status in ['open', 'planned', 'shipped']`). Suggestion documents contain no PII (only public `authorName` display handle, never email/phone).
2. **Verified Auth Required for Writes**: Creating, editing, deleting, or upvoting a suggestion requires an authenticated account with `request.auth.token.email_verified == true`.
3. **Identity Integrity**: `authorUid` on `/suggestions/{suggestionId}` and `voterUid` on `/suggestions/{suggestionId}/votes/{voteId}` must strictly match `request.auth.uid`, with `voteId == request.auth.uid`.
4. **Atomic Vote Coupling**: Every vote doc creation/deletion inside `/suggestions/{suggestionId}/votes/{voteId}` must atomically increment/decrement `upvoteCount` by exactly `1` on the parent `/suggestions/{suggestionId}` document in the same batch (`existsAfter` / `getAfter`).
5. **Immutable Creator & Server Timestamps**: `authorUid` and `createdAt` can never change after creation; `createdAt`/`updatedAt` must equal `request.time`.
6. **Admin Moderation**: Bootstrapped verified admin (`lexerthegamerxd@gmail.com` with `email_verified == true`) or `/admins/{uid}` members may update suggestion `status` (`open | planned | shipped`) or delete abusive posts.

## 2. The "Dirty Dozen" Payloads (Expected `PERMISSION_DENIED`)
1. Unauthenticated suggestion creation.
2. Verified user creating a suggestion with `authorUid` spoofed to another UID.
3. Verified user creating a suggestion with an extra ghost field (`isPinned: true`).
4. Verified user creating a suggestion with forged `upvoteCount: 999` or non-`open` `status: 'shipped'`.
5. Verified user creating a suggestion with forged past/future `createdAt` (not `request.time`).
6. Verified user submitting an oversized `title` (> 100 chars) or `description` (> 800 chars).
7. Verified user writing a document with an invalid 1KB/special-character document ID (`../bad!id`).
8. Unverified email user matching admin email (`email_verified: false`) attempting admin update/delete.
9. Non-owner user attempting to edit another user's suggestion `title` or `description`.
10. User attempting to increment `upvoteCount` by `+50` without creating a matching `/votes/{uid}` document.
11. User attempting to create `/votes/{otherUid}` or duplicate vote doc without updating parent `upvoteCount` atomically.
12. Non-admin attempting to edit a suggestion after it reached terminal `status: 'shipped'` or mutate `status`.
