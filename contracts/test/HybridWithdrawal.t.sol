// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {HybridWithdrawal} from "./fixtures/HybridWithdrawal.sol";

contract HybridWithdrawalTest is HybridWithdrawal {
    function testOpenSSLWithdrawal() public {
        HYBRID_VM.chainId(1);
        HYBRID_VM.warp(DEADLINE - 1);
        _checkHybridWithdrawal();
    }
}
