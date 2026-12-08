// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {SLHDSA128s} from "../src/SLHDSA128s.sol";

interface SLHFixtureReader {
    function readFileBinary(string calldata path) external view returns (bytes memory);
}

contract SLHDSA128sTest {
    SLHFixtureReader private constant vm = SLHFixtureReader(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes private constant KEY = hex"5c796283d41508e1eaee1b84c02836562f4bb3c2a46c02f1d9e94d664db0ddcd";
    bytes32 private constant MESSAGE = hex"000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

    SLHDSA128s private verifier;

    function setUp() public {
        verifier = new SLHDSA128s();
    }

    function testOpenSSLSignature() public view {
        require(verifier.verify(KEY, MESSAGE, signature()));
    }

    // Three keys, each with a message and its signature, from scripts/reference-signatures.mjs.
    function testReferenceSignatures() public view {
        this.checkReferences(vm.readFileBinary("test/fixtures/slh-sha2-128s-reference.bin"));
    }

    function checkReferences(bytes calldata fixture) external view {
        require(fixture.length == 3 * 7920);
        for (uint256 start; start < fixture.length; start += 7920) {
            bytes calldata record = fixture[start:start + 7920];
            require(verifier.verify(record[:32], bytes32(record[32:64]), record[64:]));
        }
    }

    function testDifferentMessageAndSignature() public view {
        bytes memory sig = signature();
        require(!verifier.verify(KEY, bytes32(0), sig));
        sig[16] ^= 0x01;
        require(!verifier.verify(KEY, MESSAGE, sig));
    }

    function testWrongLengths() public view {
        require(!verifier.verify(hex"0102", MESSAGE, signature()));
        require(!verifier.verify(KEY, MESSAGE, hex"01"));
    }

    // The public fixture was signed and separately verified using OpenSSL 3.6.2
    // pkeyutl -rawin, SLH-DSA-SHA2-128s, with the default empty signing context.
    function signature() private view returns (bytes memory) {
        return vm.readFileBinary("test/fixtures/slh-sha2-128s.sig");
    }
}
