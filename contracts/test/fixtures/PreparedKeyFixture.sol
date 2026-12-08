// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {MLDSAKey} from "../../src/MLDSAKey.sol";
import {MLDSA44} from "../../src/MLDSA44.sol";
import {KeccakHelper} from "../../src/KeccakHelper.sol";

interface FixtureVm {
    function readFileBinary(string calldata path) external view returns (bytes memory);
    function readFile(string calldata path) external view returns (string memory);
    function parseBytes(string calldata data) external pure returns (bytes memory);
    function getCode(string calldata artifact) external view returns (bytes memory);
}

abstract contract PreparedKeyFixture {
    FixtureVm private constant fixtureVm = FixtureVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function prepare(bytes calldata key) external pure returns (bytes memory) {
        return MLDSAKey.prepare(key);
    }

    function wireKey() internal view returns (bytes memory key) {
        key = fixtureVm.readFileBinary("test/fixtures/mldsa44.bin");
        assembly ("memory-safe") { mstore(key, 1312) }
    }

    function deployMLVerifier() internal returns (MLDSA44) {
        bytes memory runtime =
            fixtureVm.parseBytes(string.concat("0x", fixtureVm.readFile("src/vendor/fireblocks/f1600_170.hex")));
        address helper = address(new KeccakHelper(runtime));
        return deployMLVerifierWith(helper);
    }

    function deployMLVerifierWith(address helper) internal returns (MLDSA44) {
        bytes memory init = bytes.concat(fixtureVm.getCode("MLDSA44.sol:MLDSA44"), abi.encode(helper));
        address verifier;
        assembly ("memory-safe") { verifier := create(0, add(init, 32), mload(init)) }
        if (verifier == address(0)) {
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                returndatacopy(ptr, 0, returndatasize())
                revert(ptr, returndatasize())
            }
        }
        return MLDSA44(verifier);
    }
}
