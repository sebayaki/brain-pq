// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {IPQVerifier} from "./IPQVerifier.sol";
import {Shake} from "./Shake.sol";

/// Pure ML-DSA-44 verification, FIPS 204 Algorithms 3 and 8, with empty context.
contract MLDSA44 is IPQVerifier {
    uint256 private constant Q = 8_380_417;
    uint256 private constant GAMMA1 = 131_072;
    uint256 private constant GAMMA2 = 95_232;
    uint256 private constant BETA = 78;

    // Three-byte big-endian entries 1753^BitRev8(i) mod Q, for i = 0..255.
    bytes private constant TWIDDLES =
        hex"000001495e023975673965694f062b53df734fe0334f066b76b1ae360dd528edb0207fe439728370894a0881926d3dc84c729441e0b428a3d266528a4a18a77940340a52ee6b7d814e9f1d1a28772571df1649ee7611bd492bb72af69722d8d536f72a30911e29d13f49267350685f2010a23887f711b2c30603a40e2bed10b72c4a5f351f9d15428cd43177f420e612341c1d1ad87373668149553f3952f662564a65ad05439a1c53aa5f30b622087f383b0e6d2c83da1c496e330e2b1c5b702ee3f1137eb957a9303ac6ef3fd54c4eb2ea503ee17bb1752648b41ef2561d90a245a6d42ae59b52589c6ef1f53f7288175102075d591187ba52aca9773e9e0296d82592ec4cff12404ce84aa5821e54e64f16c11a7e7903978f4e481731b8595884cc1b48275b63d05d787a35225e400c7e6c09d15bd5326bc4d3258ecb2e534c097a6c3b88206d285c2ca4f8337caa14b2a055853628f18655795d4af670234a8675e82678de6605528c7adf590f6e175bf3da459b7e628b345dbecb1a9e7b0006d96257c5574b3c69a8ef28983864b5fe7ef8f52a4e78120a230154a809b7ff435e87437ff85cd5b44dc04e4728af7f735d0c8d0d0f66d55a6d8061ab98185d96437f314682986629604bd57928de06465d8d49b0e309b4347c0db35a68b0409ba964d3d521762a658591246e3948c39b7bc7594f5859392db223092312eb67454df230c31c28542413232e7faf802dbfcb022a0b7e832c26587a6b3375095b766be1cc5e061e78e00d628c373da6044ae53c1f1d686330bb7361b85ea06c671ac7201fc65ba4ff60d77208f2016de024080e6d56038e6956881e6d3e2603bd6a9dfa07c0176dbfd474d0bd63e1e35195737ab60d2867ba2decd458018c3f4cf50b7009427e233cbd372733336739571a4b5d1969261ef20611c14e4c76c83cf42f7fb19a6af66c2e16693352d6034760085260741e782f63166f0a1107c0f1776d0b0d1ff03458240223d468c5595e88852faa3223fc655e694251e0ed65adb32ca5e679e1fe7b406435e1dd433aac464ade1cfe1473f1ce10170e74b6d7";

    function verify(bytes calldata pk, bytes32 digest, bytes calldata sig) external pure returns (bool) {
        if (pk.length != 1312 || sig.length != 2420) return false;
        bytes memory hints = decodeHints(sig[2336:]);
        if (hints.length == 0) return false;

        uint256[256] memory roots = twiddles();
        uint256[256][4] memory z;
        for (uint256 col; col < 4; ++col) {
            if (!decodeZ(sig[32 + col * 576:], z[col])) return false;
            ntt(z[col], roots, false);
        }

        uint256[256] memory challenge = sampleInBall(sig[:32]);
        ntt(challenge, roots, false);
        bytes memory w1 = new bytes(768);
        for (uint256 row; row < 4; ++row) {
            uint256[256] memory w = rowProduct(pk, row, z, challenge, roots);
            packHighBits(w1, row, w, hints);
        }
        bytes memory tr = Shake.hash256(pk, 64);
        bytes memory mu = Shake.hash256(abi.encodePacked(tr, hex"0000", digest), 64);
        return bytes32(sig[:32]) == bytes32(Shake.hash256(bytes.concat(mu, w1), 32));
    }

    // The hint has at most 80 sorted positions followed by four cumulative counts.
    function decodeHints(bytes calldata packed) private pure returns (bytes memory hints) {
        hints = new bytes(1024);
        uint256 used;
        for (uint256 row; row < 4; ++row) {
            uint256 end = uint8(packed[80 + row]);
            if (end < used || end > 80) return new bytes(0);
            for (uint256 i = used; i < end; ++i) {
                if (i > used && packed[i] <= packed[i - 1]) return new bytes(0);
                hints[256 * row + uint8(packed[i])] = 0x01;
            }
            used = end;
        }
        for (uint256 i = used; i < 80; ++i) {
            if (packed[i] != 0) return new bytes(0);
        }
    }

    function unpack(bytes calldata data, uint256 bit, uint256 mask) private pure returns (uint256 value) {
        // The requested 10 or 18 bits span at most three little-endian octets.
        assembly ("memory-safe") {
            let word := calldataload(add(data.offset, shr(3, bit)))
            let chunk := or(byte(0, word), or(shl(8, byte(1, word)), shl(16, byte(2, word))))
            value := and(shr(and(bit, 7), chunk), mask)
        }
    }

    function decodeZ(bytes calldata packed, uint256[256] memory z) private pure returns (bool) {
        for (uint256 j; j < 256; ++j) {
            uint256 t = unpack(packed, j * 18, 0x3ffff);
            if (t <= BETA || t >= 2 * GAMMA1 - BETA) return false;
            z[j] = addmod(GAMMA1, Q - t, Q);
        }
        return true;
    }

    // SampleInBall, FIPS 204 Algorithm 29. Continue the XOF as needed.
    function sampleInBall(bytes calldata seed) private pure returns (uint256[256] memory c) {
        Shake.Sponge memory sponge = Shake.absorb(seed, 136);
        bytes memory stream = Shake.blockBytes(sponge);
        uint256 signs;
        for (uint256 j; j < 8; ++j) signs |= uint256(uint8(stream[j])) << (8 * j);
        uint256 pos = 8;
        for (uint256 i = 256 - 39; i < 256; ++i) {
            uint256 j;
            do {
                if (pos == stream.length) {
                    pos = 0;
                    stream = Shake.blockBytes(sponge);
                }
                j = uint8(stream[pos++]);
            } while (j > i);
            c[i] = c[j];
            c[j] = signs & 1 == 0 ? 1 : Q - 1;
            signs >>= 1;
        }
    }

    function rowProduct(
        bytes calldata pk,
        uint256 row,
        uint256[256][4] memory z,
        uint256[256] memory c,
        uint256[256] memory roots
    ) private pure returns (uint256[256] memory w) {
        bytes calldata packedT1 = pk[32 + row * 320:];
        for (uint256 j; j < 256; ++j) w[j] = unpack(packedT1, j * 10, 1023) << 13;
        ntt(w, roots, false);
        for (uint256 j; j < 256; ++j) w[j] = Q - mulmod(w[j], c[j], Q);
        addMatrixRow(w, z, bytes32(pk[:32]), row);
        ntt(w, roots, true);
    }

    // ExpandA produces four independent NTT polynomials per row. SHAKE128's
    // rate is divisible by three. Each stream tracks its own accepted count.
    function addMatrixRow(uint256[256] memory w, uint256[256][4] memory z, bytes32 rho, uint256 row) private pure {
        Shake.Sponge memory sponge = Shake.matrixSponge(rho, row);
        uint256[4] memory used;
        bytes memory stream = new bytes(168);
        bool complete;
        while (!complete) {
            Shake.permute(sponge);
            complete = true;
            for (uint256 col; col < 4; ++col) {
                Shake.writeStream(sponge.lanes, stream, col);
                used[col] = addSampled(w, z[col], stream, used[col]);
                if (used[col] < 256) complete = false;
            }
        }
    }

    function addSampled(uint256[256] memory w, uint256[256] memory z, bytes memory stream, uint256 count)
        private
        pure
        returns (uint256)
    {
        assembly ("memory-safe") {
            let end := add(add(stream, 32), 168)
            for { let p := add(stream, 32) } and(lt(p, end), lt(count, 256)) { p := add(p, 3) } {
                let word := mload(p)
                let v := or(byte(0, word), or(shl(8, byte(1, word)), shl(16, and(byte(2, word), 127))))
                if lt(v, 8380417) {
                    let target := add(w, shl(5, count))
                    mstore(target, addmod(mload(target), mulmod(v, mload(add(z, shl(5, count))), 8380417), 8380417))
                    count := add(count, 1)
                }
            }
        }
        return count;
    }

    function packHighBits(bytes memory out, uint256 row, uint256[256] memory w, bytes memory hints) private pure {
        assembly ("memory-safe") {
            // FIPS 204 UseHint with (q-1)/(2*gamma2) = 44.
            function highBits(r, hint) -> high {
                high := div(add(r, 95231), 190464)
                let positiveLow := and(lt(high, 44), gt(r, mul(high, 190464)))
                if eq(high, 44) { high := 0 }
                if hint { high := mod(add(high, sub(43, mul(42, positiveLow))), 44) }
            }
            let src := w
            let h := add(add(hints, 32), shl(8, row))
            let dest := add(add(out, 32), mul(192, row))
            let end := add(w, 8192)
            for {} lt(src, end) {} {
                // Four six-bit high parts become three consecutive little-endian bytes.
                let flags := mload(h)
                let a := highBits(mload(src), byte(0, flags))
                let b := highBits(mload(add(src, 32)), byte(1, flags))
                let c := highBits(mload(add(src, 64)), byte(2, flags))
                let d := highBits(mload(add(src, 96)), byte(3, flags))
                mstore8(dest, or(a, shl(6, b)))
                mstore8(add(dest, 1), or(shr(2, b), shl(4, c)))
                mstore8(add(dest, 2), or(shr(4, c), shl(2, d)))
                dest := add(dest, 3)
                h := add(h, 4)
                src := add(src, 128)
            }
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

    /// FIPS 204 Algorithms 41 and 42. All residues are in [0,Q-1].
    function ntt(uint256[256] memory a, uint256[256] memory roots, bool inverse) private pure {
        assembly ("memory-safe") {
            let q := 8380417
            // Iterate over memory pointers directly. The second operand is a fixed stride away.
            let m := roots
            let end := add(a, 8192)
            switch inverse
            case 0 {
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
            default {
                m := add(roots, 8192)
                for { let stride := 32 } lt(stride, 8192) { stride := shl(1, stride) } {
                    for { let start := a } lt(start, end) { start := add(start, shl(1, stride)) } {
                        m := sub(m, 32)
                        let z := sub(q, mload(m))
                        let midpoint := add(start, stride)
                        for { let p := start } lt(p, midpoint) { p := add(p, 32) } {
                            let u := mload(p)
                            let second := add(p, stride)
                            let v := mload(second)
                            mstore(p, addmod(u, v, q))
                            mstore(second, mulmod(z, addmod(u, sub(q, v), q), q))
                        }
                    }
                }
                // 8347681 = 256^{-1} mod Q.
                for { let p := a } lt(p, end) { p := add(p, 32) } {
                    mstore(p, mulmod(mload(p), 8347681, q))
                }
            }
        }
    }
}
