// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

/// FIPS 202 SHAKE for byte-aligned inputs. Lanes use x + 5*y order.
library Shake {
    struct Sponge {
        uint256[25] lanes;
        uint256[25] scratch;
        bytes roundConstants;
        uint256 rate;
    }

    bytes private constant ROUND_CONSTANTS =
        hex"00000000000000010000000000008082800000000000808a8000000080008000000000000000808b000000008000000180000000800080818000000000008009000000000000008a00000000000000880000000080008009000000008000000a000000008000808b800000000000008b8000000000008089800000000000800380000000000080028000000000000080000000000000800a800000008000000a8000000080008081800000000000808000000000800000018000000080008008";

    function absorb(bytes memory input, uint256 rate) internal pure returns (Sponge memory sponge) {
        sponge.rate = rate;
        sponge.roundConstants = ROUND_CONSTANTS;
        uint256 offset;
        while (input.length - offset >= rate) {
            xorInput(sponge.lanes, input, offset, rate);
            permute(sponge);
            offset += rate;
        }
        uint256 tail = input.length - offset;
        xorInput(sponge.lanes, input, offset, tail);
        sponge.lanes[tail >> 3] ^= uint256(0x1f) << ((tail & 7) * 8);
        sponge.lanes[(rate - 1) >> 3] ^= uint256(0x80) << 56;
    }

    function xorInput(uint256[25] memory lanes, bytes memory input, uint256 offset, uint256 count) private pure {
        assembly ("memory-safe") {
            let src := add(add(input, 32), offset)
            for { let i := 0 } lt(i, count) { i := add(i, 1) } {
                let p := add(lanes, shl(5, shr(3, i)))
                mstore(p, xor(mload(p), shl(shl(3, and(i, 7)), byte(0, mload(add(src, i))))))
            }
        }
    }

    function blockBytes(Sponge memory sponge) internal pure returns (bytes memory block_) {
        permute(sponge);
        block_ = new bytes(sponge.rate);
        writeStream(sponge.lanes, block_, 0);
    }

    // Four parallel SHAKE128 streams occupy consecutive 64-bit slices in each lane.
    function matrixSponge(bytes32 rho, uint256 row) internal pure returns (Sponge memory sponge) {
        sponge.rate = 168;
        sponge.roundConstants = ROUND_CONSTANTS;
        uint256 copies = 0x1000000000000000100000000000000010000000000000001;
        xorInput(sponge.lanes, abi.encodePacked(rho), 0, 32);
        for (uint256 i; i < 4; ++i) sponge.lanes[i] *= copies;
        // Seed suffixes are column || row, followed by SHAKE domain and padding.
        sponge.lanes[4] = ((row << 8) | 0x1f0000) * copies | (1 << 64) | (2 << 128) | (3 << 192);
        sponge.lanes[20] = (uint256(1) << 63) * copies;
    }

    function writeStream(uint256[25] memory lanes, bytes memory out, uint256 stream) internal pure {
        assembly ("memory-safe") {
            let ptr := add(out, 32)
            let shift := shl(6, stream)
            for { let i := 0 } lt(i, mload(out)) { i := add(i, 8) } {
                let lane := shr(shift, mload(add(lanes, shl(2, i))))
                let p := add(ptr, i)
                mstore8(p, lane)
                mstore8(add(p, 1), shr(8, lane))
                mstore8(add(p, 2), shr(16, lane))
                mstore8(add(p, 3), shr(24, lane))
                mstore8(add(p, 4), shr(32, lane))
                mstore8(add(p, 5), shr(40, lane))
                mstore8(add(p, 6), shr(48, lane))
                mstore8(add(p, 7), shr(56, lane))
            }
        }
    }

    // ML-DSA-44 requests at most 64 digest bytes, within one SHAKE256 block.
    function hash256(bytes memory input, uint256 length) internal pure returns (bytes memory output) {
        Sponge memory sponge = absorb(input, 136);
        output = blockBytes(sponge);
        assembly ("memory-safe") { mstore(output, length) }
    }

    function permute(Sponge memory sponge) internal pure {
        uint256[25] memory a = sponge.lanes;
        uint256[25] memory b = sponge.scratch;
        bytes memory rc = sponge.roundConstants;
        assembly ("memory-safe") {
            function rol64(v, n) -> rotated {
                // Broadcast the wrap mask to each 64-bit slice.
                let low := mul(sub(shl(n, 1), 1), 0x1000000000000000100000000000000010000000000000001)
                rotated := or(and(shl(n, v), not(low)), and(shr(sub(64, n), v), low))
            }
            function lane(base, i) -> v { v := mload(add(base, shl(5, i))) }
            function put(base, i, v) { mstore(add(base, shl(5, i)), v) }
            function parity(base, x) -> c {
                c := xor(
                    xor(lane(base, x), lane(base, add(x, 5))),
                    xor(lane(base, add(x, 10)), xor(lane(base, add(x, 15)), lane(base, add(x, 20))))
                )
            }
            for { let r := 0 } lt(r, 24) { r := add(r, 1) } {
                // Theta. d[x] corrects each lane in column x.
                let c0 := parity(a, 0)
                let c1 := parity(a, 1)
                let c2 := parity(a, 2)
                let c3 := parity(a, 3)
                let c4 := parity(a, 4)
                let d0 := xor(c4, rol64(c1, 1))
                let d1 := xor(c0, rol64(c2, 1))
                let d2 := xor(c1, rol64(c3, 1))
                let d3 := xor(c2, rol64(c4, 1))
                let d4 := xor(c3, rol64(c0, 1))
                // Rho and pi, using the fixed lane rotations from FIPS 202.
                put(b, 0, xor(lane(a, 0), d0))
                put(b, 10, rol64(xor(lane(a, 1), d1), 1))
                put(b, 20, rol64(xor(lane(a, 2), d2), 62))
                put(b, 5, rol64(xor(lane(a, 3), d3), 28))
                put(b, 15, rol64(xor(lane(a, 4), d4), 27))
                put(b, 16, rol64(xor(lane(a, 5), d0), 36))
                put(b, 1, rol64(xor(lane(a, 6), d1), 44))
                put(b, 11, rol64(xor(lane(a, 7), d2), 6))
                put(b, 21, rol64(xor(lane(a, 8), d3), 55))
                put(b, 6, rol64(xor(lane(a, 9), d4), 20))
                put(b, 7, rol64(xor(lane(a, 10), d0), 3))
                put(b, 17, rol64(xor(lane(a, 11), d1), 10))
                put(b, 2, rol64(xor(lane(a, 12), d2), 43))
                put(b, 12, rol64(xor(lane(a, 13), d3), 25))
                put(b, 22, rol64(xor(lane(a, 14), d4), 39))
                put(b, 23, rol64(xor(lane(a, 15), d0), 41))
                put(b, 8, rol64(xor(lane(a, 16), d1), 45))
                put(b, 18, rol64(xor(lane(a, 17), d2), 15))
                put(b, 3, rol64(xor(lane(a, 18), d3), 21))
                put(b, 13, rol64(xor(lane(a, 19), d4), 8))
                put(b, 14, rol64(xor(lane(a, 20), d0), 18))
                put(b, 24, rol64(xor(lane(a, 21), d1), 2))
                put(b, 9, rol64(xor(lane(a, 22), d2), 61))
                put(b, 19, rol64(xor(lane(a, 23), d3), 56))
                put(b, 4, rol64(xor(lane(a, 24), d4), 14))
                // Chi operates on independent rows.
                for { let i := 0 } lt(i, 25) { i := add(i, 5) } {
                    let b0 := lane(b, i)
                    let b1 := lane(b, add(i, 1))
                    let b2 := lane(b, add(i, 2))
                    let b3 := lane(b, add(i, 3))
                    let b4 := lane(b, add(i, 4))
                    put(a, i, xor(b0, and(not(b1), b2)))
                    put(a, add(i, 1), xor(b1, and(not(b2), b3)))
                    put(a, add(i, 2), xor(b2, and(not(b3), b4)))
                    put(a, add(i, 3), xor(b3, and(not(b4), b0)))
                    put(a, add(i, 4), xor(b4, and(not(b0), b1)))
                }
                // Iota.
                put(
                    a,
                    0,
                    xor(
                        lane(a, 0),
                        mul(
                            shr(192, mload(add(add(rc, 32), shl(3, r)))),
                            0x1000000000000000100000000000000010000000000000001
                        )
                    )
                )
            }
        }
    }
}
