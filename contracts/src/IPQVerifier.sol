// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @notice Verifies a pure FIPS signature over the 32 message bytes in digest with an empty context.
interface IPQVerifier {
    function verify(bytes calldata publicKey, bytes32 digest, bytes calldata signature) external view returns (bool);
}
