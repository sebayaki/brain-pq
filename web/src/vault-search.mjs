// SPDX-License-Identifier: MIT
import { DeploymentUnavailableError, NotBrainPQVaultError, inspectVault, predictVault, publicClient } from './chain.mjs';
import { deploymentFor } from './deployments.mjs';

// Only the public candidate address leaves the device. Verify a vault before reporting a match.
export async function searchVaults({ networks, keys, address, signal, found, unavailable, clientFor = publicClient, manifestFor = deploymentFor }) {
  let next = 0;
  async function search() {
    while (!signal.aborted && next < networks.length) {
      const network = networks[next++];
      try {
        const deployment = manifestFor(network.id);
        const candidate = keys ? predictVault(keys, deployment) : address;
        const client = clientFor(network);
        const [chainId, code] = await Promise.all([client.getChainId(), client.getCode({ address: candidate })]);
        if (chainId !== network.id) throw new Error('The RPC returned a different chain.');
        if (!code || code === '0x' || signal.aborted) continue;
        const info = await inspectVault(client, candidate, deployment);
        if (!signal.aborted && (!keys || (info.slhKeyHash === keys.slhKeyHash && info.mlKeyHash === keys.mlKeyHash)))
          found(network.id);
      } catch (error) {
        if (!signal.aborted && !(error instanceof NotBrainPQVaultError || error instanceof DeploymentUnavailableError)) unavailable(network.id);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, networks.length) }, search));
}
