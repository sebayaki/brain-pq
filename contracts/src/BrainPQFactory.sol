// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {BrainPQVault} from "./BrainPQVault.sol";
import {MLDSAKey} from "./MLDSAKey.sol";
import {IPQVerifier} from "./IPQVerifier.sol";

contract BrainPQFactory {
    IPQVerifier public immutable slhVerifier;
    IPQVerifier public immutable mlVerifier;

    error VaultAlreadyExists(address vault);

    event VaultCreated(address indexed vault, bytes32 indexed slhKeyHash, bytes32 indexed mlKeyHash);

    constructor(IPQVerifier slh, IPQVerifier ml) {
        if (address(slh) == address(ml) || address(slh).code.length == 0 || address(ml).code.length == 0) {
            revert BrainPQVault.InvalidVerifiers();
        }
        slhVerifier = slh;
        mlVerifier = ml;
    }

    /// @notice Anyone may sponsor creation. The ordered key commitments bind the address and spending authority.
    function createVault(bytes32 slhKeyHash, bytes32 mlKeyHash, bytes calldata mlPublicKey)
        external
        returns (BrainPQVault vault)
    {
        if (slhKeyHash == bytes32(0) || mlKeyHash == bytes32(0)) revert BrainPQVault.InvalidKeyCommitment();
        address predicted = predictVault(slhKeyHash, mlKeyHash);
        if (predicted.code.length != 0) revert VaultAlreadyExists(predicted);
        if (keccak256(MLDSAKey.prepare(mlPublicKey)) != mlKeyHash) revert BrainPQVault.InvalidKeyCommitment();
        vault = new BrainPQVault{salt: bytes32(0)}(slhVerifier, mlVerifier, slhKeyHash, mlKeyHash);
        emit VaultCreated(address(vault), slhKeyHash, mlKeyHash);
    }

    /// @notice CREATE2 uses a fixed salt because the initialization code already commits to both public keys.
    function predictVault(bytes32 slhKeyHash, bytes32 mlKeyHash) public view returns (address) {
        bytes32 initHash = keccak256(
            bytes.concat(type(BrainPQVault).creationCode, abi.encode(slhVerifier, mlVerifier, slhKeyHash, mlKeyHash))
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(0), initHash)))));
    }
}
