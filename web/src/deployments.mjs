// SPDX-License-Identifier: MIT
import { networkFor } from './network.mjs';
import release from './deployment.json' with { type: 'json' };
import plan from '../../contracts/scripts/mainnet-create2.json' with { type: 'json' };

const { BrainPQFactory, SLHDSA128s, MLDSA44, KeccakHelper } = plan.contracts;
const expected = {
  factory: BrainPQFactory.address, factoryCodeHash: BrainPQFactory.runtimeCodeHash,
  slhVerifier: SLHDSA128s.address, slhCodeHash: SLHDSA128s.runtimeCodeHash,
  mlVerifier: MLDSA44.address, mlCodeHash: MLDSA44.runtimeCodeHash,
  keccakHelper: KeccakHelper.address, helperCodeHash: KeccakHelper.runtimeCodeHash,
};

export function deploymentFor(chainId) {
  networkFor(chainId);
  const recorded = release.networks[chainId];
  if (recorded && recorded.chainId !== chainId) throw new Error('Deployment manifest chain ID mismatch.');
  if (recorded && Object.entries(expected).some(([key, value]) => recorded[key] !== value))
    throw new Error('Deployment manifest does not match the pinned infrastructure.');
  // The shared CREATE2 plan contains no claimed transaction hashes or deployment block.
  // Either form must pass the same live code, verifier and address checks.
  return { chainId, ...(recorded || expected), vaultCreationCode: release.vaultCreationCode };
}
