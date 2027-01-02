# Maya Wallet live-transaction smoke — 2027-01-02

The four user-facing write flows of Maya Wallet were executed against the **live** chain through
the real service functions the pages call — not through test doubles.

| | |
|---|---|
| Chain | `Jade`, runtime spec **131**, transaction version 7 (live, 2027-01-02) |
| Signer | market-maker key file `~/.belizechain-keys/sudo-old-2026-11-17.json` → `r1T7BYVAQEF6GVZJFuvCqaHQt7tfdw8zdHyaNwjeHYmbdkYaP` |
| Counterparty | oracle-1 `r1T2JCTaZwVBkagJo9QGSwdSuCEJzxYRAvdZuLHJnEbbUBa2N` |
| Runner | Node 24.15.0, workstation (no extension — see the shim below) |
| Existing export fixes in the same change | `registerDomain` tier fix + `/bns` registration form (see §2) |

The record lives with the audited service files. The harness is re-runnable; see §5.

---

## 1. What ran, what landed

All four came from the real exports in `maya-wallet/src/services/` (`blockchain.ts`,
`pallets/staking.ts`, `pallets/governance.ts`, `pallets/bns.ts`), invoked exactly the way the
pages invoke them.

| # | Page | Service call | Tx hash | Result |
|---|---|---|---|---|
| 1 | `/send` | `submitTransfer(mm, oracle-1, '1', 'dalla')` | `0x8f09a7556f35ea19c5c2d112c89c1da1f17ef60f42953f7049eff3baabcc9313` (block `0xa31748af847fa87bccae695de3e5cd9ecaaa19821e5a2030a5ed6a93b8780535`) | ✅ 1 DALLA moved. mm free `2,948,910.963429197436` → `2,948,909.963268837089` (fee 0.000160360347); oracle-1 `539.968690064163` → `540.968690064163` |
| 2 | `/staking` | `stakeDalla(mm, '1000', 100, 'Maya Wallet')` → `staking.joinValidators` | `0xf6f58f877feb650a9d3102902b1b37c54925b5c5ce4701beec393a49f513c5dd` | ✅ `getStakingInfo` before: `None`, `0.00` → after: **`Active`**, `1000.00` (scores quality 80 / timeliness 90 / honesty 100 / compliance 100). `staking.validatorCount` **3 → 4**. mm is a keyless validator entry (`staking.validators(mm)`: stake 1,000,000,000,000,000 planck, computeCapacity 100, location `Maya Wallet`); no `session` keys were set, so the consensus authority set is unchanged |
| 3 | `/governance` | `submitProposal(mm, { value '1', beneficiary oracle-1, …, category 'Community' })` → `governance.proposeTreasurySpend` | `0xbf6f1feb61ef9ebf8bf0f9a96fce1c9687d6ffa83a737c3e34aa0b4b0f712a32` | ✅ `TreasurySpendProposed` **proposalId 7** (threshold 1, created 1,261,304, expires 1,693,304). Read back via `governance.treasurySpendProposals(7)` — 1 DALLA → oracle-1, description is title + blank line + body (166 bytes) |
| 4 | `/bns` | `registerDomain(mm, 'live-smoke.bz', 0)` → `bns.registerDomain(name, tier)` | `0xa40e5a424e20fa26d58936014b41306427b93528139c692cb58259475bfcc653` | ✅ cost **100.00 DALLA** (tier 0 Standard, 13-char name → ×1). `bns.domainRegistry('live-smoke.bz')`: owner mm, tier Standard, purchasePrice 100,000,000,000,000 planck, registeredAt 1,261,309. `bns.totalDomains` **4 → 5** |

State at head **1,261,313** (2027-01-02 ~12:57 UTC): mm free `2,948,809.951167380618` DALLA,
reserved `103.1939`, frozen `1,000` (the stake lock); oracle-1 free `540.978690064163`;
`staking.validatorCount` **4**; `governance.nextTreasuryProposalId` **8**; `bns.totalDomains` **5**.

### Side effects created while isolating the signing failure

Debugging the bad-signature failure (see §3) created seven extra treasury proposals through the
direct Keyring signing path (underlying `@polkadot/api` `signAndSend(pair)`) before the harness
pass worked:

| Proposal | Created at block | Description bytes |
|---|---|---|
| 0 (`0xe65f8f64e02d37bf62453293234a26a70fc310ff0426fc961346a269569c2c78`) | 1,260,920 | 166 |
| 1 (`0xee30deaca0fe4949c81cbfe5f33a6264c21f54fdd21fa3c9d11a1f3f2f17ef78`) | 1,260,995 | 55 |
| 2 | 1,261,222 | 166 |
| 3 | 1,261,274 | 40 |
| 4 | 1,261,279 | 166 |
| 5 | 1,261,289 | 166 |
| 6 | 1,261,293 | 166 |
| 7 (harness) | 1,261,304 | 166 |

All 8 (0–7) are **proposer mm → 1 DALLA → oracle-1**, threshold 1, **unexecuted**. Proposals cost
only the ~0.00019 DALLA fee at creation; the 1 DALLA only moves if a proposal is executed. They
expire 432,000 blocks (~30 days at 6 s) after creation. No cleanup extrinsic exists; leave them to
expire, or deliberately exercise execution/voting on them as the governance test.

---

## 2. Fixes shipped with the smoke — `registerDomain` tier + `/bns` registration form

Found while preparing the `/bns` step of this smoke:

- **`registerDomain` in `bns.ts` passed its `years` argument to the pallet's `tier` parameter**
  (`api.tx.bns.registerDomain(normalizedDomain, years)` against `register_domain(name, tier)`).
  The old form's "years" selector therefore chose *which tier you bought* (1 = Premium, 2 =
  Government, 3 = Verified — needing L3 KYC) and bought no time at all: registration on chain is
  **permanent** (no duration, no expiry, `expiryDate: 0` in the registry record).
  Now: `export type DomainTier = 0 | 1 | 2 | 3` and
  `registerDomain(address, domain, tier: DomainTier = 0)` calls the pallet with the tier directly.
  The smoke proved it live: tier 0, 13-char name → **100.00 DALLA**, charged once.
- **The `/bns` registration form showed invented fees** — a per-year price table and an ×5 bBZD
  rate. Replaced with a **Registration Tier selector** at the pallet's real one-time prices
  (`calculate_domain_price(tier, name length)`): Standard 100, Premium 500, Government 50,
  Verified 1000 base, each × a name-length multiplier (≤2 chars ×10, 3 ×5, 4 ×2, else ×1; length
  counts the full name incl. `.bz`). Selecting Verified shows the L3-KYC note.
- Removed the **`autoBindDid` checkbox** ("Sovereign Bindings"): its state was never sent by
  `registerDomain` (the pallet has no such argument); it was dead UI.
- Banner/copy now say "One-time registration fee, permanent ownership".

---

## 3. Why a shim, and the signing rules it had to reproduce

The services sign through `@polkadot/extension-dapp`'s `web3FromAddress(address)` — the browser
extension, which cannot run headless. `maya-wallet/scripts/extension-shim.mjs` stands in for it:

- `web3FromAddress(address)` returns `{ address, signer: { signPayload(payloadJson) } }` backed by
  the harness Keyring pair (it refuses to sign for any other address).
- `signPayload` must build the bytes the chain verifies, and there are three traps — all three
  were hit live before the harness passed:

1. **MultiSignature prefix.** The returned signature is a `MultiSignature` value:
   enum index byte `0x01` (Sr25519) followed by the 64-byte signature. A bare 64-byte signature
   fails client-side in `addSignature` (`Unable to create Enum via index 90 …`).
2. **Sign `ExtrinsicPayload` built from the JSON directly — not from a re-created `SignerPayload`.**
   `SignerPayload.toPayload()` flattens `runtimeVersion` into `specVersion`/`transactionVersion`;
   rebuilding a `SignerPayload` from that JSON leaves its `runtimeVersion` field empty, so the
   spec/tx versions silently become `0` and every signature is rejected. Build
   `registry.createTypeUnsafe('ExtrinsicPayload', [payloadJson, { version }])` and sign
   `.toU8a({ method: true })`.
3. **Payloads longer than 256 bytes are signed as `blake2_256(payload)`.** Substrate verifies
   signatures over the hash once the signing payload exceeds 256 bytes, and polkadot-js does the
   same in `@polkadot/types/extrinsic/util.js sign()`. The long-description proposal payload is
   **297 bytes**, so raw-signing it produced `1010: Invalid Transaction: Transaction has a bad
   signature` on every attempt (repeated across the harness and direct-submission paths, while
   every <256-byte payload — transfer, stake, short-description proposal, domain registration —
   passed). Hashing `> 256` fixed it; the same proposal then landed (proposalId 7). Note the
   failure is *not* specific to the proposal: **any call whose signing payload exceeds 256
   bytes** needs the hash step.

Observed along the way: sr25519 signing here is **randomized** (two signatures over an identical
payload differ), so signature bytes are not an equality oracle; compare the decoded extrinsic or
the signed data instead.

The shim stubs `web3Enable`→`[]`, `web3Accounts`→`[]`, `web3FromSource`→throws (only used by
`submitTransfer`'s fallback path, which never runs after `web3FromAddress` succeeds).

---

## 4. Harness mechanics (`maya-wallet/scripts/live-tx-smoke.mjs`)

- Registers Node 24 `module.registerHooks` hooks before any app import:
  `@polkadot/extension-dapp` → `extension-shim.mjs`; `@/…` → `maya-wallet/src/…`;
  extension-less relative imports inside `maya-wallet/src` → `.ts/.tsx/index.ts`. TypeScript
  sources load through Node 24's native type stripping.
- Sets `NEXT_PUBLIC_BLOCKCHAIN_WS` (if unset) to `UI_SMOKE_WS` or `wss://testnet.belizechain.org/ws`
  before importing the services, then `initializeApi()` from the real `blockchain.ts`.
- Puts `{ pair, api }` on `globalThis.__MAYA_LIVE_SMOKE__` for the shim. The key file is read into
  a Keyring only — only the address and file basename are printed.
- Steps: `send` → `stake` → `proposal` → `bns`; each prints before/after state and the service
  result. `--dry-run` loads every module and prints state without submitting; `--only=send,stake`
  picks steps; `UI_SMOKE_DEBUG=1` prints the payload JSON, signing data and signature.
- The `proposal` step uses the long description (166 bytes) deliberately — it is what exercises
  the >256-byte hash rule.

---

## 5. Re-running

```bash
cd /home/wicked/Projects/Belizechain/ui
node maya-wallet/scripts/live-tx-smoke.mjs --dry-run                 # module load + state only
node maya-wallet/scripts/live-tx-smoke.mjs --only=send               # one step
UI_SMOKE_KEY_FILE=~/.belizechain-keys/<key>.json \
  node maya-wallet/scripts/live-tx-smoke.mjs                         # full run
```

Note: re-running `--only=stake` after the first run will fail at dispatch
(`joinValidators` rejects an existing validator; the mm account is already in
`staking.validators` — run `stake` only once per account). `--only=bns` skips registration when
the domain already exists.

---

## 6. Gates (2027-01-02, ui repo)

| Gate | Result |
|---|---|
| `npx tsc --noEmit` (shared / maya-wallet / blue-hole-portal) | 0 errors each |
| `npx eslint src` | maya-wallet **267** warnings · blue-hole-portal **144** · shared **15** — **0 errors** |
| `npm run build` (maya-wallet) | exit 0 (first invocation hits the known next@16.4.3 security nudge `SecurityFatalError`; retry passes — same as the prior audit runs) |
| `npx vitest run` (root) | 5 files, 56 passed / 1 skipped |
| `check-doc-claims.sh ui` | PASSED |
