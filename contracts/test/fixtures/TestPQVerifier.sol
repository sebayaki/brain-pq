// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {IPQVerifier} from "../../src/IPQVerifier.sol";

/// Test double for the verifier ABI. The marker binds test data to a key and message.
contract TestPQVerifier is IPQVerifier {
    bytes1 private immutable scheme;

    constructor(bytes1 scheme_) {
        scheme = scheme_;
    }

    function signature(bytes calldata publicKey, bytes32 digest, uint256 length) external view returns (bytes memory) {
        return bytes.concat(keccak256(abi.encode(scheme, publicKey, digest)), new bytes(length - 32));
    }

    function verify(bytes calldata publicKey, bytes32 digest, bytes calldata proof) external view returns (bool) {
        return proof.length >= 32 && bytes32(proof[:32]) == keccak256(abi.encode(scheme, publicKey, digest));
    }
}
