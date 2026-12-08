// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {Shake} from "./Shake.sol";

/// Canonical preparation of a FIPS 204 wire key for the packed ML-DSA verifier.
library MLDSAKey {
    error InvalidMLPublicKey();
    uint256 internal constant PREPARED_SIZE = 20544;

    // Three-byte big-endian entries 1753^BitRev8(i) mod Q, for i = 0..255.
    bytes private constant TWIDDLES =
        hex"000001495e023975673965694f062b53df734fe0334f066b76b1ae360dd528edb0207fe439728370894a0881926d3dc84c729441e0b428a3d266528a4a18a77940340a52ee6b7d814e9f1d1a28772571df1649ee7611bd492bb72af69722d8d536f72a30911e29d13f49267350685f2010a23887f711b2c30603a40e2bed10b72c4a5f351f9d15428cd43177f420e612341c1d1ad87373668149553f3952f662564a65ad05439a1c53aa5f30b622087f383b0e6d2c83da1c496e330e2b1c5b702ee3f1137eb957a9303ac6ef3fd54c4eb2ea503ee17bb1752648b41ef2561d90a245a6d42ae59b52589c6ef1f53f7288175102075d591187ba52aca9773e9e0296d82592ec4cff12404ce84aa5821e54e64f16c11a7e7903978f4e481731b8595884cc1b48275b63d05d787a35225e400c7e6c09d15bd5326bc4d3258ecb2e534c097a6c3b88206d285c2ca4f8337caa14b2a055853628f18655795d4af670234a8675e82678de6605528c7adf590f6e175bf3da459b7e628b345dbecb1a9e7b0006d96257c5574b3c69a8ef28983864b5fe7ef8f52a4e78120a230154a809b7ff435e87437ff85cd5b44dc04e4728af7f735d0c8d0d0f66d55a6d8061ab98185d96437f314682986629604bd57928de06465d8d49b0e309b4347c0db35a68b0409ba964d3d521762a658591246e3948c39b7bc7594f5859392db223092312eb67454df230c31c28542413232e7faf802dbfcb022a0b7e832c26587a6b3375095b766be1cc5e061e78e00d628c373da6044ae53c1f1d686330bb7361b85ea06c671ac7201fc65ba4ff60d77208f2016de024080e6d56038e6956881e6d3e2603bd6a9dfa07c0176dbfd474d0bd63e1e35195737ab60d2867ba2decd458018c3f4cf50b7009427e233cbd372733336739571a4b5d1969261ef20611c14e4c76c83cf42f7fb19a6af66c2e16693352d6034760085260741e782f63166f0a1107c0f1776d0b0d1ff03458240223d468c5595e88852faa3223fc655e694251e0ed65adb32ca5e679e1fe7b406435e1dd433aac464ade1cfe1473f1ce10170e74b6d7";

    function prepare(bytes calldata pk) internal pure returns (bytes memory out) {
        if (pk.length != 1312) revert InvalidMLPublicKey();
        out = new bytes(PREPARED_SIZE);
        bytes memory tr = Shake.hash256(pk, 64);
        assembly ("memory-safe") { mcopy(add(out, 32), add(tr, 32), 64) }
        uint256[256] memory roots = twiddles();
        uint256[256] memory w;
        uint256 largeCoefficients;
        for (uint256 row; row < 4; ++row) {
            bytes calldata packedT1 = pk[32 + row * 320:];
            for (uint256 j; j < 256; ++j) {
                uint256 lifted = unpackT1(packedT1, j * 10) << 13;
                w[j] = lifted;
                // |centered lift| > gamma2, as specified by the registration floor.
                if (lifted > 95232 && lifted < 8380417 - 95232) ++largeCoefficients;
            }
            ntt(w, roots);
            // Each big-endian EVM word holds eight little-indexed uint32 lanes.
            for (uint256 k; k < 32; ++k) {
                uint256 v;
                for (uint256 l; l < 8; ++l) v |= w[k * 8 + l] << (32 * l);
                assembly ("memory-safe") { mstore(add(add(out, 96), add(shl(10, row), shl(5, k))), v) }
            }
            expand(out, bytes32(pk[:32]), row);
        }
        if (largeCoefficients < 512) revert InvalidMLPublicKey();
    }

    function expand(bytes memory out, bytes32 rho, uint256 row) private pure {
        // Expand four SHAKE128 streams for this matrix row in parallel.
        Shake.Sponge memory sponge = Shake.matrixSponge(rho, row);
        uint256[4] memory used;
        bytes memory stream = new bytes(168);
        bool complete;
        while (!complete) {
            Shake.permute(sponge);
            complete = true;
            for (uint256 col; col < 4; ++col) {
                Shake.writeStream(sponge.lanes, stream, col);
                uint256 count = used[col];
                assembly ("memory-safe") {
                    let dest := add(add(out, 4192), add(shl(12, row), shl(10, col)))
                    let end := add(add(stream, 32), 168)
                    for { let p := add(stream, 32) } and(lt(p, end), lt(count, 256)) { p := add(p, 3) } {
                        let word := mload(p)
                        let v := or(byte(0, word), or(shl(8, byte(1, word)), shl(16, and(byte(2, word), 127))))
                        if lt(v, 8380417) {
                            let target := add(dest, shl(5, shr(3, count)))
                            mstore(target, or(mload(target), shl(shl(5, and(count, 7)), v)))
                            count := add(count, 1)
                        }
                    }
                }
                used[col] = count;
                if (count < 256) complete = false;
            }
        }
    }

    function unpackT1(bytes calldata data, uint256 bit) private pure returns (uint256 value) {
        // Read one 10-bit coefficient in the little-endian t1 encoding.
        assembly ("memory-safe") {
            let word := calldataload(add(data.offset, shr(3, bit)))
            let chunk := or(byte(0, word), or(shl(8, byte(1, word)), shl(16, byte(2, word))))
            value := and(shr(and(bit, 7), chunk), 1023)
        }
    }

    function twiddles() private pure returns (uint256[256] memory roots) {
        bytes memory packed = TWIDDLES;
        assembly ("memory-safe") {
            for { let i := 0 } lt(i, 256) { i := add(i, 1) } {
                mstore(add(roots, shl(5, i)), shr(232, mload(add(add(packed, 32), mul(3, i)))))
            }
        }
    }

    /// FIPS 204 Algorithm 41. All residues are in [0,Q-1].
    function ntt(uint256[256] memory a, uint256[256] memory roots) private pure {
        assembly ("memory-safe") {
            let q := 8380417
            // Iterate over memory pointers directly. The second operand is a fixed stride away.
            let m := roots
            let end := add(a, 8192)

            for { let stride := 4096 } gt(stride, 31) { stride := shr(1, stride) } {
                for { let start := a } lt(start, end) { start := add(start, shl(1, stride)) } {
                    m := add(m, 32)
                    let z := mload(m)
                    let midpoint := add(start, stride)
                    for { let p := start } lt(p, midpoint) { p := add(p, 32) } {
                        let u := mload(p)
                        let second := add(p, stride)
                        let v := mulmod(z, mload(second), q)
                        mstore(p, addmod(u, v, q))
                        mstore(second, addmod(u, sub(q, v), q))
                    }
                }
            }
        }
    }
}
