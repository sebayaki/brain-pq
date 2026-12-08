// SPDX-License-Identifier: BUSL-1.1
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

    error InvalidVerifiers();
    error InvalidKeyCommitment();
    error InvalidNonce();
    error Expired();
    error InvalidWithdrawal();
    error InvalidSLHSignature();
    error InvalidMLSignature();
    error TransferFailed();

    event Withdrawn(
        uint256 indexed nonce,
        AssetKind kind,
        address indexed token,
        address indexed recipient,
        uint256 amount,
        uint256 tokenId
    );

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant WITHDRAWAL_TYPEHASH = keccak256(
        "Withdrawal(uint8 kind,address token,address recipient,uint256 amount,uint256 tokenId,uint256 nonce,uint256 deadline)"
    );

    IPQVerifier public immutable slhVerifier;
    IPQVerifier public immutable mlVerifier;
    bytes32 public immutable slhKeyHash;
    bytes32 public immutable mlKeyHash;
    uint256 public nonce;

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
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("BrainPQVault"), keccak256("1"), block.chainid, address(this))
        );
        // All fields are static, so the tuple has the same ABI encoding as its fields in order.
        bytes32 structHash = keccak256(abi.encode(WITHDRAWAL_TYPEHASH, w));
        return keccak256(abi.encodePacked(hex"1901", domain, structHash));
    }

    /// @notice Anyone can submit a withdrawal signed by both keys. The deadline is an inclusive Unix timestamp.
    function withdraw(
        Withdrawal calldata w,
        bytes calldata slhKey,
        bytes calldata slhSignature,
        bytes calldata preparedMLKey,
        bytes calldata mlSignature
    ) external {
        if (w.nonce != nonce) revert InvalidNonce();
        if (w.deadline == 0 || w.deadline < block.timestamp) revert Expired();
        if (w.recipient == address(0) || w.amount == 0) revert InvalidWithdrawal();
        if (w.kind == AssetKind.ETH) {
            if (w.token != address(0) || w.tokenId != 0) revert InvalidWithdrawal();
        } else {
            if (w.token.code.length == 0) revert InvalidWithdrawal();
            if (w.kind == AssetKind.ERC20 && w.tokenId != 0) revert InvalidWithdrawal();
            if (w.kind == AssetKind.ERC721 && w.amount != 1) revert InvalidWithdrawal();
        }

        bytes32 digest = withdrawalDigest(w);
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
