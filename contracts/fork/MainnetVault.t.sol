// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {PreparedKeyFixture} from "../test/fixtures/PreparedKeyFixture.sol";
import {BrainPQFactory} from "../src/BrainPQFactory.sol";
import {BrainPQVault} from "../src/BrainPQVault.sol";
import {TestPQVerifier} from "../test/fixtures/TestPQVerifier.sol";
import {HybridWithdrawal} from "../test/fixtures/HybridWithdrawal.sol";

interface ForkVm {
    function envString(string calldata key) external view returns (string memory);
    function createSelectFork(string calldata rpc, uint256 blockNumber) external returns (uint256);
    function deal(address account, uint256 balance) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
}

interface TokenBalance {
    function balanceOf(address account) external view returns (uint256);
}

interface SwapRouter {
    function swapExactETHForTokens(uint256 minOut, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);
}

interface Collectible {
    function ownerOf(uint256 id) external view returns (address);
    function safeTransferFrom(address from, address to, uint256 id) external;
}

interface WrappedETH {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

interface CryptoPunks {
    function punkIndexToAddress(uint256 index) external view returns (address);
    function transferPunk(address to, uint256 index) external;
}

interface ConditionalTokens {
    function prepareCondition(address oracle, bytes32 questionId, uint256 outcomes) external;
    function getConditionId(address oracle, bytes32 questionId, uint256 outcomes) external pure returns (bytes32);
    function splitPosition(
        address collateral,
        bytes32 parent,
        bytes32 condition,
        uint256[] calldata partition,
        uint256 amount
    ) external;
    function getCollectionId(bytes32 parent, bytes32 condition, uint256 indexSet) external view returns (bytes32);
    function getPositionId(address collateral, bytes32 collection) external pure returns (uint256);
    function safeBatchTransferFrom(
        address from,
        address to,
        uint256[] calldata ids,
        uint256[] calldata amounts,
        bytes calldata data
    ) external;
    function balanceOf(address owner, uint256 id) external view returns (uint256);
}

abstract contract MainnetFork {
    ForkVm internal constant vm = ForkVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant FORK_BLOCK = 24_000_000;

    function setUp() public virtual {
        vm.createSelectFork(vm.envString("MAINNET_RPC_URL"), FORK_BLOCK);
        require(block.chainid == 1 && block.number == FORK_BLOCK, "Expected pinned mainnet fork");
    }
}

contract MainnetHybridTest is MainnetFork, HybridWithdrawal {
    function testMainnetOpenSSLWithdrawal() public {
        _checkHybridWithdrawal();
    }
}

contract MainnetVaultTest is MainnetFork, PreparedKeyFixture {
    address private constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address private constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
    address private constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    SwapRouter private constant ROUTER = SwapRouter(0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D);
    Collectible private constant BAYC = Collectible(0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D);
    ConditionalTokens private constant POSITIONS = ConditionalTokens(0xC59b0e4De5F1248C1140964E0fF287B192407E0C);
    CryptoPunks private constant PUNKS = CryptoPunks(0xb47e3cd837dDF8e4c57F05d70Ab865de6e193BBB);
    address private constant RECIPIENT = address(0xBEEF);

    BrainPQVault private vault;
    TestPQVerifier private slh;
    TestPQVerifier private ml;
    bytes private slhKey;
    bytes private mlKey;

    function setUp() public override {
        super.setUp();
        vm.deal(address(this), 1 ether);
        slh = new TestPQVerifier(0x01);
        ml = new TestPQVerifier(0x02);
        slhKey = new bytes(32);
        bytes memory raw = wireKey();
        mlKey = this.prepare(raw);
        BrainPQFactory factory = new BrainPQFactory(slh, ml);
        bytes32 slhHash = keccak256(slhKey);
        bytes32 mlHash = keccak256(mlKey);
        address predicted = factory.predictVault(slhHash, mlHash);
        vault = factory.createVault(slhHash, mlHash, raw);
        require(address(vault) == predicted && predicted.code.length > 0, "Unexpected vault");
    }

    function testMainnetETHWithdrawal() public {
        (bool ok,) = address(vault).call{value: 0.02 ether}("");
        require(ok, "ETH deposit failed");
        uint256 before = RECIPIENT.balance;
        _withdraw(BrainPQVault.AssetKind.ETH, address(0), 0.015 ether, 0);
        require(RECIPIENT.balance == before + 0.015 ether && address(vault).balance == 0.005 ether, "Wrong balances");
    }

    function testMainnetUSDCAndNoReturnUSDTWithdrawals() public {
        _roundTripStablecoin(USDC);
        _roundTripStablecoin(USDT);
        require(vault.nonce() == 2, "Expected two withdrawals");
    }

    function _roundTripStablecoin(address token) private {
        address[] memory path = new address[](2);
        path[0] = WETH;
        path[1] = token;
        uint256[] memory amounts =
            ROUTER.swapExactETHForTokens{value: 0.01 ether}(1, path, address(vault), block.timestamp);
        uint256 deposited = amounts[1];
        require(deposited != 0 && TokenBalance(token).balanceOf(address(vault)) == deposited, "Wrong deposit");
        uint256 before = TokenBalance(token).balanceOf(RECIPIENT);
        _withdraw(BrainPQVault.AssetKind.ERC20, token, deposited, 0);
        require(TokenBalance(token).balanceOf(RECIPIENT) == before + deposited, "Wrong recipient balance");
        require(TokenBalance(token).balanceOf(address(vault)) == 0, "Tokens left in vault");
    }

    function testMainnetERC721SafeDepositAndWithdrawal() public {
        uint256 id = 1;
        address owner = BAYC.ownerOf(id);
        vm.prank(owner);
        BAYC.safeTransferFrom(owner, address(vault), id);
        require(BAYC.ownerOf(id) == address(vault), "Missing deposit");
        _withdraw(BrainPQVault.AssetKind.ERC721, address(BAYC), 1, id);
        require(BAYC.ownerOf(id) == RECIPIENT, "Wrong NFT recipient");
    }

    function testMainnetERC1155BatchDepositAndSingleWithdrawal() public {
        address depositor = address(0xA11CE);
        uint256 stake = 0.01 ether;
        vm.deal(depositor, stake);
        uint256[] memory partition = new uint256[](2);
        partition[0] = 1;
        partition[1] = 2;
        bytes32 question = keccak256("BrainPQ fork fixture");
        vm.startPrank(depositor);
        WrappedETH(WETH).deposit{value: stake}();
        require(WrappedETH(WETH).approve(address(POSITIONS), stake), "Approval failed");
        POSITIONS.prepareCondition(depositor, question, 2);
        bytes32 condition = POSITIONS.getConditionId(depositor, question, 2);
        POSITIONS.splitPosition(WETH, bytes32(0), condition, partition, stake);
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        for (uint256 i; i < 2; ++i) {
            ids[i] = POSITIONS.getPositionId(WETH, POSITIONS.getCollectionId(bytes32(0), condition, partition[i]));
            amounts[i] = stake;
        }
        POSITIONS.safeBatchTransferFrom(depositor, address(vault), ids, amounts, "");
        vm.stopPrank();

        require(POSITIONS.balanceOf(address(vault), ids[0]) == stake, "Missing position");
        _withdraw(BrainPQVault.AssetKind.ERC1155, address(POSITIONS), stake, ids[0]);
        require(POSITIONS.balanceOf(RECIPIENT, ids[0]) == stake, "Wrong payout");
        require(POSITIONS.balanceOf(address(vault), ids[0]) == 0, "Wrong debited balance");
        require(POSITIONS.balanceOf(address(vault), ids[1]) == stake, "Wrong sibling balance");
    }

    function testMainnetCallMovesCryptoPunk() public {
        uint256 id = 1;
        address owner = PUNKS.punkIndexToAddress(id);
        vm.prank(owner);
        PUNKS.transferPunk(address(vault), id);
        require(PUNKS.punkIndexToAddress(id) == address(vault), "Missing deposit");
        _execute(address(PUNKS), 0, abi.encodeCall(PUNKS.transferPunk, (RECIPIENT, id)));
        require(PUNKS.punkIndexToAddress(id) == RECIPIENT, "Wrong punk owner");
    }

    function testMainnetCallsWrapAndUnwrapETH() public {
        (bool ok,) = address(vault).call{value: 0.02 ether}("");
        require(ok, "ETH deposit failed");
        _execute(WETH, 0.02 ether, abi.encodeCall(WrappedETH.deposit, ()));
        require(
            TokenBalance(WETH).balanceOf(address(vault)) == 0.02 ether && address(vault).balance == 0, "Not wrapped"
        );
        // WETH pays the vault while the call is still running.
        _execute(WETH, 0, abi.encodeCall(WrappedETH.withdraw, (0.015 ether)));
        require(address(vault).balance == 0.015 ether && vault.nonce() == 2, "Not unwrapped");
    }

    function _execute(address target, uint256 value, bytes memory data) private {
        BrainPQVault.Call memory c =
            BrainPQVault.Call(target, value, data, address(this), vault.nonce(), block.timestamp + 60);
        bytes32 digest = vault.callDigest(c);
        vault.execute(c, slhKey, slh.signature(slhKey, digest, 7856), mlKey, ml.signature(mlKey, digest, 2420));
    }

    function _withdraw(BrainPQVault.AssetKind kind, address token, uint256 amount, uint256 id) private {
        BrainPQVault.Withdrawal memory w =
            BrainPQVault.Withdrawal(kind, token, RECIPIENT, amount, id, vault.nonce(), block.timestamp + 60);
        bytes32 digest = vault.withdrawalDigest(w);
        vault.withdraw(w, slhKey, slh.signature(slhKey, digest, 7856), mlKey, ml.signature(mlKey, digest, 2420));
    }
}
