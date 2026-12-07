// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {IPQVerifier} from "./IPQVerifier.sol";

/// @notice FIPS 205 SLH-DSA-SHA2-128s verification for a 32-byte message and an empty context.
contract SLHDSA128s is IPQVerifier {
    // The final eight bytes of an ADRSc hold (chain, step) or (height, index).
    // The byte at bit 96 selects the FIPS 205 address type.
    uint176 private constant WOTS_PK = uint176(1) << 96;
    uint176 private constant TREE = uint176(2) << 96;
    uint176 private constant FORS_TREE = uint176(3) << 96;
    uint176 private constant FORS_ROOTS = uint176(4) << 96;

    function verify(bytes calldata publicKey, bytes32 digest, bytes calldata signature) external view returns (bool) {
        if (publicKey.length != 32 || signature.length != 7856) return false;
        bytes16 seed = bytes16(publicKey[:16]);
        bytes16 randomizer = bytes16(signature[:16]);
        // H_msg uses a single SHA-256 MGF1 block for the 30-byte output. The
        // 00 00 prefix selects pure SLH-DSA with a zero-length context.
        bytes32 messageHash = sha256(abi.encodePacked(randomizer, publicKey, hex"0000", digest));
        uint256 indices = uint256(sha256(abi.encodePacked(randomizer, seed, messageHash, bytes4(0))));
        uint64 tree = uint64(indices >> 32) & ((uint64(1) << 54) - 1);
        uint32 leaf = uint32(indices >> 16) & 0x1ff;
        uint176 addressBase = (uint176(tree) << 104) | (uint176(leaf) << 64);
        bytes16 node = forsRoot(seed, addressBase, indices, signature[16:2928]);
        for (uint176 layer; layer < 7; ++layer) {
            addressBase = (layer << 168) | (uint176(tree) << 104);
            uint256 start = 2928 + layer * 704;
            node = wotsRoot(seed, addressBase | (uint176(leaf) << 64), node, signature[start:start + 560]);
            node = branchRoot(seed, addressBase | TREE, leaf, node, signature[start + 560:start + 704]);
            leaf = uint32(tree & 0x1ff);
            tree >>= 9;
        }
        return node == bytes16(publicKey[16:]);
    }

    function forsRoot(bytes16 seed, uint176 addressBase, uint256 indices, bytes calldata signature)
        private
        pure
        returns (bytes16)
    {
        // FORS uses fourteen 12-bit leaf indices from the high 168 bits of H_msg.
        bytes memory roots;
        for (uint32 i; i < 14; ++i) {
            uint32 index = (i << 12) | uint32((indices >> (244 - i * 12)) & 0xfff);
            uint256 start = i * 208;
            uint176 treeAddress = addressBase | FORS_TREE;
            bytes16 node = treeHash(seed, treeAddress | index, signature[start:start + 16]);
            node = branchRoot(seed, treeAddress, index, node, signature[start + 16:start + 208]);
            roots = bytes.concat(roots, node);
        }
        return treeHash(seed, addressBase | FORS_ROOTS, roots);
    }

    function wotsRoot(bytes16 seed, uint176 keyAddress, bytes16 message, bytes calldata signature)
        private
        view
        returns (bytes16)
    {
        // WOTS+ uses 32 base-16 message digits and three base-16 checksum digits.
        uint256 digits = uint128(message);
        uint256 checksum;
        for (uint256 i; i < 32; ++i) {
            checksum += 15 - ((digits >> (4 * i)) & 15);
        }
        digits = (digits << 12) | checksum;
        bytes memory tips;
        for (uint32 chain; chain < 35; ++chain) {
            bytes16 node = bytes16(signature[16 * chain:16 * (chain + 1)]);
            uint176 chainAddress = keyAddress | (uint176(chain) << 32);
            uint32 first = uint32((digits >> (4 * (34 - chain))) & 15);
            tips = bytes.concat(tips, wotsChain(seed, chainAddress, node, first));
        }
        return treeHash(seed, keyAddress | WOTS_PK, tips);
    }

    function wotsChain(bytes16 seed, uint176 chainAddress, bytes16 node, uint32 first) private view returns (bytes16) {
        // The SHA-256 precompile hashes seed (16 bytes), padding (48), ADRSc (22)
        // and the previous node (16). Reuse one 102-byte input for all chain steps.
        assembly ("memory-safe") {
            let input := mload(0x40)
            mstore(input, seed)
            mstore(add(input, 16), 0)
            mstore(add(input, 48), 0)
            let output := add(input, 128)
            for { let step := first } lt(step, 15) { step := add(step, 1) } {
                mstore(add(input, 64), shl(80, or(chainAddress, step)))
                mstore(add(input, 86), node)
                if iszero(staticcall(gas(), 2, input, 102, output, 32)) { revert(0, 0) }
                node := mload(output)
            }
        }
        return node;
    }

    function branchRoot(bytes16 seed, uint176 treeAddress, uint32 index, bytes16 node, bytes calldata path)
        private
        pure
        returns (bytes16)
    {
        for (uint32 height; 16 * height < path.length; ++height) {
            bytes16 sibling = bytes16(path[16 * height:16 * (height + 1)]);
            bytes memory children = (index & 1 == 0) ? abi.encodePacked(node, sibling) : abi.encodePacked(sibling, node);
            index >>= 1;
            node = treeHash(seed, treeAddress | (uint176(height + 1) << 32) | index, children);
        }
        return node;
    }

    function treeHash(bytes16 seed, uint176 adrs, bytes memory input) private pure returns (bytes16) {
        // F, H, and T_l share this construction for the SHA2-128 parameter sets.
        return bytes16(sha256(abi.encodePacked(seed, bytes32(0), bytes16(0), adrs, input)));
    }
}
