#!/usr/bin/env node
/**
 * Maya Wallet live-transaction smoke test.
 *
 * Drives the real UI service functions — the same calls the pages make —
 * against a live BelizeChain node:
 *
 *   1. /send        -> submitTransfer()   (balances.transferKeepAlive, DALLA)
 *   2. /staking     -> stakeDalla()       (staking.joinValidators)
 *   3. /governance  -> submitProposal()   (governance.proposeTreasurySpend)
 *   4. /bns         -> registerDomain()   (bns.registerDomain)
 *
 * The services import `@polkadot/extension-dapp` for signing, which needs a
 * browser extension. This harness registers Node module hooks that map that
 * specifier to `extension-shim.mjs` (a signer backed by the keyring pair from
 * UI_SMOKE_KEY_FILE) and resolve `@/…` + extension-less relative imports to
 * the TypeScript sources the bundler would resolve.
 *
 * Usage (from the ui repo):
 *   UI_SMOKE_KEY_FILE=~/.belizechain-keys/sudo-old-2026-11-17.json \
 *   UI_SMOKE_WS=wss://testnet.belizechain.org/ws \
 *   node maya-wallet/scripts/live-tx-smoke.mjs [--dry-run] [--only=send,stake,proposal,bns]
 *
 * `--dry-run` loads every module and prints the signer's balances without
 * submitting anything. Nothing secret is printed; the key file is read into a
 * Keyring only.
 */

import { registerHooks } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '../src');

function resolveSourceFile(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@polkadot/extension-dapp') {
      return {
        url: pathToFileURL(path.join(HERE, 'extension-shim.mjs')).href,
        shortCircuit: true,
      };
    }
    if (specifier.startsWith('@/')) {
      const url = resolveSourceFile(path.join(SRC, specifier.slice(2)));
      if (url) return { url, shortCircuit: true };
    }
    // Extension-less relative imports inside the app sources (what the
    // bundler resolves; plain Node ESM does not).
    if (
      context.parentURL?.includes('/maya-wallet/src/') &&
      (specifier.startsWith('./') || specifier.startsWith('../'))
    ) {
      const url = resolveSourceFile(
        path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier),
      );
      if (url) return { url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',')) : null;
const wants = (step) => !only || only.has(step);

process.env.NEXT_PUBLIC_BLOCKCHAIN_WS ||=
  process.env.UI_SMOKE_WS || 'wss://testnet.belizechain.org/ws';

// oracle-1 — a second account we control, used as the transfer recipient,
// treasury beneficiary and nothing else.
const TEST_RECIPIENT = 'r1T2JCTaZwVBkagJo9QGSwdSuCEJzxYRAvdZuLHJnEbbUBa2N';
const KEY_FILE =
  process.env.UI_SMOKE_KEY_FILE ||
  path.join(homedir(), '.belizechain-keys/sudo-old-2026-11-17.json');

const { Keyring } = await import('@polkadot/keyring');
const { cryptoWaitReady } = await import('@polkadot/util-crypto');
await cryptoWaitReady();

const keyData = JSON.parse(readFileSync(KEY_FILE, 'utf8'));
const keyring = new Keyring({ type: 'sr25519', ss58Format: 1981 });
const pair = keyData.secretPhrase
  ? keyring.addFromUri(keyData.secretPhrase)
  : keyData.secretSeed
    ? keyring.addFromUri(keyData.secretSeed)
    : null;
if (!pair) {
  throw new Error('UI_SMOKE_KEY_FILE has neither secretPhrase nor secretSeed.');
}

const { initializeApi, disconnectApi } = await import(
  pathToFileURL(path.join(SRC, 'services/blockchain.ts')).href
);
const api = await initializeApi();
globalThis.__MAYA_LIVE_SMOKE__ = { pair, api };

const head = await api.rpc.chain.getHeader();
console.log(
  'connected:',
  (await api.rpc.system.chain()).toString(),
  'spec',
  api.runtimeVersion.specVersion.toString(),
  'head',
  head.number.toNumber(),
);
console.log('signer:', pair.address, `(key file: ${path.basename(KEY_FILE)})`);

const freeOf = async (account) =>
  (await api.query.system.account(account)).data.free.toString();

async function sendStep() {
  console.log('\n== send DALLA (submitTransfer) ==');
  const { submitTransfer } = await import(
    pathToFileURL(path.join(SRC, 'services/blockchain.ts')).href
  );
  const beforeSigner = await freeOf(pair.address);
  const beforeRecipient = await freeOf(TEST_RECIPIENT);
  if (dryRun) {
    console.log('dry-run: signer free', beforeSigner, '-> recipient', TEST_RECIPIENT, beforeRecipient);
    return;
  }
  const result = await submitTransfer(pair.address, TEST_RECIPIENT, '1', 'dalla');
  console.log('tx:', result);
  console.log('signer free:', beforeSigner, '->', await freeOf(pair.address));
  console.log('recipient free:', beforeRecipient, '->', await freeOf(TEST_RECIPIENT));
}

async function stakeStep() {
  console.log('\n== stake DALLA (stakeDalla -> staking.joinValidators) ==');
  const { stakeDalla, getStakingInfo } = await import(
    pathToFileURL(path.join(SRC, 'services/pallets/staking.ts')).href
  );
  const before = await getStakingInfo(pair.address);
  console.log('before:', before.validatorStatus, before.totalStaked);
  if (dryRun) return;
  const result = await stakeDalla(pair.address, '1000', 100, 'Maya Wallet');
  console.log('tx:', result);
  const after = await getStakingInfo(pair.address);
  console.log('after:', after.validatorStatus, after.totalStaked, JSON.stringify(after.scores));
}

async function proposalStep() {
  console.log('\n== treasury proposal (submitProposal -> governance.proposeTreasurySpend) ==');
  const { submitProposal } = await import(
    pathToFileURL(path.join(SRC, 'services/pallets/governance.ts')).href
  );
  if (dryRun) return;
  const result = await submitProposal(pair.address, {
    value: '1',
    beneficiary: TEST_RECIPIENT,
    title: 'Maya Wallet live-tx smoke test',
    description:
      'Submitted through the /governance page code path during the Maya Wallet live-transaction smoke test (2027-01-02). 1 DALLA to oracle-1.',
    category: 'Community',
  });
  console.log('tx:', result);
  if (result.proposalIndex >= 0) {
    const proposal = await api.query.governance.treasurySpendProposals(result.proposalIndex);
    console.log('treasurySpendProposals:', proposal.isSome ? JSON.stringify(proposal.unwrap().toHuman()) : 'none');
  }
}

async function bnsStep() {
  console.log('\n== register .bz domain (registerDomain -> bns.registerDomain) ==');
  const { registerDomain, getDomain } = await import(
    pathToFileURL(path.join(SRC, 'services/pallets/bns.ts')).href
  );
  const name = 'live-smoke.bz';
  const existing = await getDomain(name);
  if (existing) {
    console.log('already registered:', JSON.stringify(existing));
    return;
  }
  if (dryRun) {
    console.log('dry-run: would register', name, 'at tier 0 (Standard)');
    return;
  }
  const result = await registerDomain(pair.address, name, 0);
  console.log('tx:', result);
  const record = await getDomain(name);
  console.log('domain:', JSON.stringify(record));
}

try {
  if (wants('send')) await sendStep();
  if (wants('stake')) await stakeStep();
  if (wants('proposal')) await proposalStep();
  if (wants('bns')) await bnsStep();
} finally {
  await disconnectApi();
}
