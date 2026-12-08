// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {KECCAK_RUNTIME_HASH} from "./KeccakHelper.sol";
import {IPQVerifier} from "./IPQVerifier.sol";
import {MLDSAKey} from "./MLDSAKey.sol";
import {shake256Batch170} from "./vendor/fireblocks/FastKeccak170.sol";
import {unpackHFast, unpackZPacked, useHintSwar, sampleInBallPacked, matvecRow} from "./vendor/fireblocks/Decode.sol";
import {nttFwV3, nttFwTable} from "./vendor/fireblocks/Ntt.sol";
import {nttInvV3, nttInvTable} from "./vendor/fireblocks/InvNtt.sol";

uint256 constant PK_T1_OFF = 64; // t1hat = NTT(2^d * t1), 4 polys x 32 words
uint256 constant PK_A_OFF = 4160; // Ahat = ExpandA(rho), 16 polys row-major

/// Adapted from Fireblocks' MIT-licensed verifier. Callers must authenticate the prepared key.
contract MLDSA44 is IPQVerifier {
    /// @dev Address of the Keccak-f[1600] permutation helper (raw runtime code,
    ///      deployed separately; see vendor/fireblocks/f1600_170.hex).
    address private immutable F1600;

    error BadHelper(); // helper account's code hash does not match KECCAK_RUNTIME_HASH

    /// @param f1600Helper address of the deployed Keccak-f[1600] helper; its
    ///        code hash is verified against KECCAK_RUNTIME_HASH.
    constructor(address f1600Helper) {
        if (f1600Helper.codehash != KECCAK_RUNTIME_HASH) revert BadHelper();
        F1600 = f1600Helper;
    }

    function verify(bytes calldata prepared, bytes32 digest, bytes calldata sig) external view returns (bool) {
        if (F1600.codehash != KECCAK_RUNTIME_HASH) revert BadHelper();
        if (prepared.length != MLDSAKey.PREPARED_SIZE || sig.length != 2420) return false;

        // h = HintBitUnpack(sig[2336:2420]) with ALL of FIPS 204's validity
        // conditions (monotone indices, count bounds, zero padding); total
        // weight must not exceed omega = 80.
        uint256[4] memory hMasks;
        {
            bool hOk;
            uint256 hWeight;
            (hOk, hMasks, hWeight) = unpackHFast(sig[2336:2420]);
            if (!hOk || hWeight > 80) return false;
        }
        // z = sigDecode(sig[32:2336]) with the STRICT norm check
        // ||z||inf < gamma1 - beta (FIPS 204 Alg. 3 step; strict inequality).
        uint256[][] memory zp;
        {
            bool normOk;
            (zp, normOk) = unpackZPacked(sig[32:2336]);
            if (!normOk) return false;
        }

        bytes memory mu = _computeMu(prepared, digest);

        uint256[][] memory r = _wPrimeRows(prepared, bytes32(sig[0:32]), zp);

        bytes memory w1 = useHintSwar(hMasks, r);

        return _finalHash(mu, w1) == bytes32(sig[0:32]);
    }

    /// FIPS 204 pure mode, empty context: SHAKE256(tr || 0x0000 || digest, 64).
    function _computeMu(bytes calldata prepared, bytes32 digest) private view returns (bytes memory) {
        return shake256Batch170(abi.encodePacked(prepared[:64], bytes2(0), digest), 64, F1600);
    }

    /// w'approx = NTT^-1(Ahat o NTT(z) - NTT(c) o t1hat), row by row:
    /// cHat = NTT(SampleInBall(cTilde)); zHat_j = NTT(z_j);
    /// row i: A[i] (.) zHat + (KQ28 - cHat o t1hat[i]) -> InvNTT.
    /// Rows are returned in the packed-SWAR layout (useHintSwar consumes it
    /// directly). The forward NTTs require canonical (< q) input — guaranteed
    /// by unpackZPacked and sampleInBallPacked — and emit LAZY lanes (< 17q,
    /// C9a/C9f), exactly the domain the matvec accumulator admits (O7/O8).
    /// The RAW lazy accumulator (lanes <= 4(q-1)(17q-1) + q*2^28 < 2^53, Z3
    /// obligation O8) feeds nttInvV3 directly: the inverse NTT folds the
    /// reduction into its first layer (S14/C9g) and emits canonical rows.
    function _wPrimeRows(bytes calldata prepared, bytes32 cTilde, uint256[][] memory zp)
        private
        view
        returns (uint256[][] memory r)
    {
        uint256[] memory ntProf = new uint256[](10);
        // Both twiddle tables are built ONCE here and passed to all nine
        // transforms; building them inside the transforms cost ~800 gas of
        // stores per call and leaked 9 KB of never-read memory into every
        // later allocation's expansion term (-10,321 gas end to end).
        uint256 fwT = nttFwTable();
        uint256 invT = nttInvTable();

        uint256[] memory cHat = nttFwV3(sampleInBallPacked(cTilde, F1600), ntProf, fwT);

        for (uint256 j = 0; j < 4; ++j) {
            zp[j] = nttFwV3(zp[j], ntProf, fwT);
        }

        // reused 5,120-byte scratch: A row i (4,096 B) || t1hat row i (1,024 B),
        // copied lazily per row
        uint256 scratch;
        assembly ("memory-safe") {
            scratch := mload(0x40)
            mstore(0x40, add(scratch, 0x1400))
        }
        r = new uint256[][](4);
        for (uint256 i = 0; i < 4; ++i) {
            assembly ("memory-safe") {
                calldatacopy(scratch, add(prepared.offset, add(PK_A_OFF, shl(12, i))), 0x1000)
                calldatacopy(add(scratch, 0x1000), add(prepared.offset, add(PK_T1_OFF, shl(10, i))), 0x400)
            }
            uint256[] memory acc = matvecRow(scratch, zp, cHat, scratch + 0x1000);
            nttInvV3(acc, ntProf, invT);
            r[i] = acc;
        }
    }

    /// cTilde' = SHAKE256(mu || w1Encode(w1'), 32)
    /// The 832-byte preimage spans 7 rate blocks; the batched entry point runs
    /// all 7 permutations in one staticcall (832 != 800, no fallback needed).
    function _finalHash(bytes memory mu, bytes memory w1) private view returns (bytes32 cPrime) {
        bytes memory fin;
        assembly ("memory-safe") {
            // raw allocation: the two mcopies below write all 832 bytes before
            // any is read, so Solidity's zero-fill is pure overhead
            fin := mload(0x40)
            mstore(fin, 832)
            mstore(0x40, add(fin, 0x360))
            mcopy(add(fin, 32), add(mu, 32), 64)
            mcopy(add(fin, 96), add(w1, 32), 768)
        }
        bytes memory ct2 = shake256Batch170(fin, 32, F1600);
        assembly ("memory-safe") {
            cPrime := mload(add(ct2, 32))
        }
    }
}
