// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {MLDSAKey} from "./MLDSAKey.sol";
import {IPQVerifier} from "./IPQVerifier.sol";

interface IERC20Transfer {
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IERC721Transfer {
    function safeTransferFrom(address from, address to, uint256 tokenId) external;
}

interface IERC1155Transfer {
    function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes calldata data) external;
}

/// @notice A vault with a fixed pair of signing keys and immutable verifier contracts.
contract BrainPQVault {
    enum AssetKind {
        ETH,
        ERC20,
        ERC721,
        ERC1155
    }

    struct Withdrawal {
        AssetKind kind;
        address token;
        address recipient;
        uint256 amount;
        uint256 tokenId;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice One call made by the vault, for assets that a withdrawal cannot move.
    struct Call {
        address target;
        uint256 value;
        bytes data;
        address submitter;
        uint256 nonce;
        uint256 deadline;
    }

    error InvalidVerifiers();
    error InvalidKeyCommitment();
    error InvalidNonce();
    error Expired();
    error InvalidWithdrawal();
    error InvalidSLHSignature();
    error InvalidMLSignature();
    error TransferFailed();
    error InvalidCall();
    error CallFailed();
    error Reentrancy();

    event Withdrawn(
        uint256 indexed nonce,
        AssetKind kind,
        address indexed token,
        address indexed recipient,
        uint256 amount,
        uint256 tokenId
    );
    event Called(uint256 indexed nonce, address indexed target, uint256 value, bytes data);

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant WITHDRAWAL_TYPEHASH = keccak256(
        "Withdrawal(uint8 kind,address token,address recipient,uint256 amount,uint256 tokenId,uint256 nonce,uint256 deadline)"
    );
    bytes32 private constant CALL_TYPEHASH =
        keccak256("Call(address target,uint256 value,bytes data,address submitter,uint256 nonce,uint256 deadline)");

    IPQVerifier public immutable slhVerifier;
    IPQVerifier public immutable mlVerifier;
    bytes32 public immutable slhKeyHash;
    bytes32 public immutable mlKeyHash;
    uint256 public nonce;
    bool private transient running;

    /// @dev A transfer or call can run code elsewhere. While it does, no other withdrawal or call may start.
    modifier nonReentrant() {
        if (running) revert Reentrancy();
        running = true;
        _;
        running = false;
    }

    constructor(IPQVerifier slhVerifier_, IPQVerifier mlVerifier_, bytes32 slhKeyHash_, bytes32 mlKeyHash_) {
        if (
            address(slhVerifier_) == address(mlVerifier_) || address(slhVerifier_).code.length == 0
                || address(mlVerifier_).code.length == 0
        ) {
            revert InvalidVerifiers();
        }
        if (slhKeyHash_ == bytes32(0) || mlKeyHash_ == bytes32(0)) revert InvalidKeyCommitment();
        slhVerifier = slhVerifier_;
        mlVerifier = mlVerifier_;
        slhKeyHash = slhKeyHash_;
        mlKeyHash = mlKeyHash_;
    }

    receive() external payable {}

    /// @notice The message bytes for both pure signature schemes, with an empty signing context.
    function withdrawalDigest(Withdrawal calldata w) public view returns (bytes32) {
        // All fields are static, so the tuple has the same ABI encoding as its fields in order.
        return _digest(keccak256(abi.encode(WITHDRAWAL_TYPEHASH, w)));
    }

    /// @notice The message bytes that both keys sign to authorize a call.
    function callDigest(Call calldata c) public view returns (bytes32) {
        return _digest(
            keccak256(abi.encode(CALL_TYPEHASH, c.target, c.value, keccak256(c.data), c.submitter, c.nonce, c.deadline))
        );
    }

    function _digest(bytes32 structHash) private view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("BrainPQVault"), keccak256("1"), block.chainid, address(this))
        );
        return keccak256(abi.encodePacked(hex"1901", domain, structHash));
    }

    /// @notice Anyone can submit a withdrawal signed by both keys. The deadline is an inclusive Unix timestamp.
    function withdraw(
        Withdrawal calldata w,
        bytes calldata slhKey,
        bytes calldata slhSignature,
        bytes calldata preparedMLKey,
        bytes calldata mlSignature
    ) external nonReentrant {
        _checkNonceAndDeadline(w.nonce, w.deadline);
        if (w.recipient == address(0) || w.amount == 0) revert InvalidWithdrawal();
        if (w.kind == AssetKind.ETH) {
            if (w.token != address(0) || w.tokenId != 0) revert InvalidWithdrawal();
        } else {
            if (w.token.code.length == 0) revert InvalidWithdrawal();
            if (w.kind == AssetKind.ERC20 && w.tokenId != 0) revert InvalidWithdrawal();
            if (w.kind == AssetKind.ERC721 && w.amount != 1) revert InvalidWithdrawal();
        }

        _verify(withdrawalDigest(w), slhKey, slhSignature, preparedMLKey, mlSignature);

        nonce = w.nonce + 1;
        emit Withdrawn(w.nonce, w.kind, w.token, w.recipient, w.amount, w.tokenId);
        if (w.kind == AssetKind.ETH) {
            (bool sent,) = payable(w.recipient).call{value: w.amount}("");
            if (!sent) revert TransferFailed();
        } else if (w.kind == AssetKind.ERC20) {
            // Some deployed tokens, including mainnet USDT, return no data on success.
            (bool ok, bytes memory result) =
                w.token.call(abi.encodeCall(IERC20Transfer.transfer, (w.recipient, w.amount)));
            if (!ok || (result.length != 0 && (result.length != 32 || abi.decode(result, (uint256)) != 1))) {
                revert TransferFailed();
            }
        } else if (w.kind == AssetKind.ERC721) {
            IERC721Transfer(w.token).safeTransferFrom(address(this), w.recipient, w.tokenId);
        } else {
            IERC1155Transfer(w.token).safeTransferFrom(address(this), w.recipient, w.tokenId, w.amount, "");
        }
    }

    /// @notice Runs a call signed by both keys. Only the account named in the call can submit it, so that
    /// account decides its gas and the transaction around it. The vault never uses delegatecall.
    function execute(
        Call calldata c,
        bytes calldata slhKey,
        bytes calldata slhSignature,
        bytes calldata preparedMLKey,
        bytes calldata mlSignature
    ) external nonReentrant {
        _checkNonceAndDeadline(c.nonce, c.deadline);
        if (msg.sender != c.submitter || c.target.code.length == 0) revert InvalidCall();
        _verify(callDigest(c), slhKey, slhSignature, preparedMLKey, mlSignature);

        nonce = c.nonce + 1;
        emit Called(c.nonce, c.target, c.value, c.data);
        (bool ok,) = c.target.call{value: c.value}(c.data);
        if (!ok) revert CallFailed();
    }

    function _checkNonceAndDeadline(uint256 signedNonce, uint256 deadline) private view {
        if (signedNonce != nonce) revert InvalidNonce();
        if (deadline == 0 || deadline < block.timestamp) revert Expired();
    }

    function _verify(
        bytes32 digest,
        bytes calldata slhKey,
        bytes calldata slhSignature,
        bytes calldata preparedMLKey,
        bytes calldata mlSignature
    ) private view {
        if (slhKey.length != 32 || slhSignature.length != 7856 || keccak256(slhKey) != slhKeyHash) {
            revert InvalidSLHSignature();
        }
        if (
            preparedMLKey.length != MLDSAKey.PREPARED_SIZE || mlSignature.length != 2420
                || keccak256(preparedMLKey) != mlKeyHash
        ) {
            revert InvalidMLSignature();
        }
        if (!slhVerifier.verify(slhKey, digest, slhSignature)) revert InvalidSLHSignature();
        if (!mlVerifier.verify(preparedMLKey, digest, mlSignature)) revert InvalidMLSignature();
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 // ERC-165
            || interfaceId == this.onERC721Received.selector || interfaceId == 0x4e2312e0; // ERC-1155 receiver
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }
}
