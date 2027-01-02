/**
 * Stand-in for `@polkadot/extension-dapp` in the live-tx smoke harness.
 *
 * The UI services obtain a signer through `web3FromAddress(address)`, which in
 * the browser talks to the Polkadot.js extension. In Node there is no
 * extension, so this module returns a signer backed by the local keyring pair
 * the harness placed on `globalThis.__MAYA_LIVE_SMOKE__` — implementing the
 * same `signPayload` interface an injected signer exposes.
 */

import { u8aConcat, u8aToHex } from '@polkadot/util';
import { blake2AsU8a } from '@polkadot/util-crypto';

// MultiSignature enum index for sr25519 (0 Ed25519, 1 Sr25519, 2 Ecdsa). The
// extension returns the signature prefixed with this byte, and polkadot.js
// decodes `{ signature }` as a MultiSignature.
const SR25519_MULTI_SIGNATURE_INDEX = 0x01;

let nextId = 1;

function smokeContext() {
  const ctx = globalThis.__MAYA_LIVE_SMOKE__;
  if (!ctx?.pair || !ctx?.api) {
    throw new Error('Live-tx harness is not initialised (no signer/api on globalThis).');
  }
  return ctx;
}

export async function web3FromAddress(address) {
  const { pair, api } = smokeContext();
  if (pair.address !== address) {
    throw new Error(`The harness key (${pair.address}) cannot sign for ${address}.`);
  }
  return {
    address,
    signer: {
      signPayload(payloadJson) {
        if (process.env.UI_SMOKE_DEBUG) {
          console.error('[shim] payload:', JSON.stringify(payloadJson));
        }
        // Sign the same SCALE payload the chain reconstructs from this JSON.
        // (Going through `SignerPayload` would lose specVersion/transactionVersion:
        // it reads them off its `runtimeVersion` field, which the JSON does not carry.)
        const payload = api.registry.createTypeUnsafe('ExtrinsicPayload', [
          payloadJson,
          { version: payloadJson.version },
        ]);
        const signingData = payload.toU8a({ method: true });
        // Substrate verifies signatures over blake2-256(payload) once the
        // signing payload exceeds 256 bytes (polkadot.js does the same in
        // @polkadot/types/extrinsic/util.js sign()).
        const toSign = signingData.length > 256 ? blake2AsU8a(signingData) : signingData;
        const signature = u8aConcat(
          new Uint8Array([SR25519_MULTI_SIGNATURE_INDEX]),
          pair.sign(toSign),
        );
        if (process.env.UI_SMOKE_DEBUG) {
          console.error('[shim] signingData:', u8aToHex(signingData));
          console.error('[shim] signature:', u8aToHex(signature));
        }
        return { id: nextId++, signature: u8aToHex(signature) };
      },
    },
  };
}

export async function web3Enable() {
  return [];
}

export async function web3Accounts() {
  return [];
}

export async function web3FromSource() {
  throw new Error('web3FromSource is not available in the live-tx harness.');
}
