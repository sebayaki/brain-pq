// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {MLDSA44} from "../src/MLDSA44.sol";

import {PreparedKeyFixture} from "./fixtures/PreparedKeyFixture.sol";

import {MLDSAKey} from "../src/MLDSAKey.sol";

interface MLFixtureReader {
    function expectRevert(bytes4 selector) external;
    function readFileBinary(string calldata path) external view returns (bytes memory);
    function readFile(string calldata path) external view returns (string memory);
    function parseJsonBytes32(string calldata json, string calldata key) external pure returns (bytes32);
}

contract MLDSA44Test is PreparedKeyFixture {
    MLFixtureReader private constant vm = MLFixtureReader(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant MESSAGE = hex"000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    MLDSA44 private verifier;

    function setUp() public {
        verifier = deployMLVerifier();
    }

    // Raw public key followed by its signature. OpenSSL 3.6.2, ML-DSA-44,
    // pkeyutl -rawin with the default empty context.
    function testOpenSSLSignature() public view {
        this.checkSignature(vm.readFileBinary("test/fixtures/mldsa44.bin"));
    }

    function checkSignature(bytes calldata fixture) external view {
        require(verifier.verify(this.prepare(fixture[:1312]), MESSAGE, fixture[1312:]));
    }

    function testPreparedCommitmentMatchesIndependentPython() public view {
        string memory vector = vm.readFile("test/fixtures/mldsa44-commitment.json");
        require(keccak256(this.prepare(wireKey())) == vm.parseJsonBytes32(vector, ".preparedKeyHash"));
    }

    function testRejectsDegeneratePublicKeys() public {
        bytes memory key = new bytes(1312);
        vm.expectRevert(MLDSAKey.InvalidMLPublicKey.selector);
        this.prepare(key);
        for (uint256 i = 32; i < key.length; ++i) key[i] = 0xff;
        vm.expectRevert(MLDSAKey.InvalidMLPublicKey.selector);
        this.prepare(key);
    }

    function testRejectsUnpinnedHelper() public {
        vm.expectRevert(MLDSA44.BadHelper.selector);
        this.deployWithHelper(address(0));
    }

    function deployWithHelper(address helper) external {
        deployMLVerifierWith(helper);
    }

    // Five keys, each with a message and its signature, from scripts/reference-signatures.mjs.
    // The third uses all 80 hint positions. The fourth and fifth hold a z coefficient at the
    // largest and the smallest accepted value.
    function testReferenceSignatures() public view {
        this.checkReferences(vm.readFileBinary("test/fixtures/mldsa44-reference.bin"));
    }

    function checkReferences(bytes calldata fixture) external view {
        require(fixture.length == 5 * 3764);
        for (uint256 start; start < fixture.length; start += 3764) {
            bytes calldata record = fixture[start:start + 3764];
            require(verifier.verify(this.prepare(record[:1312]), bytes32(record[1312:1344]), record[1344:]));
        }
    }

    function testDifferentMessageAndSignature() public view {
        this.checkChanged(vm.readFileBinary("test/fixtures/mldsa44.bin"));
    }

    function checkChanged(bytes calldata fixture) external view {
        bytes memory key = this.prepare(fixture[:1312]);
        bytes memory altered = fixture[1312:];
        require(!verifier.verify(key, bytes32(0), altered));
        altered[0] ^= 0x01;
        require(!verifier.verify(key, MESSAGE, altered));
    }

    function testRejectsMalformedEncoding() public view {
        this.checkEncoding(vm.readFileBinary("test/fixtures/mldsa44.bin"));
    }

    function checkEncoding(bytes calldata fixture) external view {
        bytes memory key = this.prepare(fixture[:1312]);
        bytes calldata signature = fixture[1312:];
        require(!verifier.verify(key, MESSAGE, ""));
        require(!verifier.verify("", MESSAGE, signature));

        bytes memory altered = signature;
        altered[2419] = 0xff; // More than 80 hint positions.
        require(!verifier.verify(key, MESSAGE, altered));

        altered = signature;
        altered[2337] = altered[2336]; // Duplicate position in polynomial zero.
        require(!verifier.verify(key, MESSAGE, altered));

        altered = signature;
        altered[2336] = signature[2337]; // Same positions in polynomial zero, out of order.
        altered[2337] = signature[2336];
        require(!verifier.verify(key, MESSAGE, altered));

        altered = signature;
        altered[2336 + uint8(signature[2419])] = 0x01; // Nonzero padding after the last position.
        require(!verifier.verify(key, MESSAGE, altered));

        altered = signature;
        altered[32] = 0;
        altered[33] = 0;
        altered[34] &= 0xfc; // First packed z value is zero, outside its norm bound.
        require(!verifier.verify(key, MESSAGE, altered));
    }
}
