// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title StrangerEscrow
/// @notice Holds both players' USDC stakes for one match and pays the winner automatically.
///         The game server never holds funds: it only signs (1) a ticket that binds two players
///         and a stake to a match id, and (2) the result. Anyone can submit the signed result.
contract StrangerEscrow {
    enum State { None, Open, Locked, Done }

    struct Match {
        address a;
        address b;
        uint128 stake;
        uint64 updatedAt;
        State state;
        bool paidA;
        bool paidB;
    }

    IERC20 public immutable token;
    address public owner;
    address public signer;
    address public feeRecipient;
    uint16 public feeBps = 200; // 2 %
    uint16 public constant MAX_FEE_BPS = 1000;
    uint64 public joinTimeout = 10 minutes;
    uint64 public settleTimeout = 1 hours;
    uint128 public minStake;
    uint128 public maxStake;

    mapping(bytes32 => Match) public matches;

    event Deposited(bytes32 indexed id, address indexed player, uint256 stake);
    event Locked(bytes32 indexed id, address a, address b, uint256 stake);
    event Settled(bytes32 indexed id, address indexed winner, uint256 payout, uint256 fee);
    event Refunded(bytes32 indexed id);
    event ConfigChanged();

    error NotOwner();
    error BadSignature();
    error BadState();
    error NotPlayer();
    error StakeOutOfRange();
    error TooEarly();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IERC20 _token, address _signer, address _feeRecipient, uint128 _minStake, uint128 _maxStake) {
        token = _token;
        owner = msg.sender;
        signer = _signer;
        feeRecipient = _feeRecipient;
        minStake = _minStake;
        maxStake = _maxStake;
    }

    // ---------- players ----------

    /// @notice Deposit your stake. Both players call this with the same server-signed ticket.
    function deposit(bytes32 id, address a, address b, uint128 stake, bytes calldata ticketSig) external {
        if (msg.sender != a && msg.sender != b) revert NotPlayer();
        if (a == b || a == address(0) || b == address(0)) revert NotPlayer();
        if (stake < minStake || stake > maxStake) revert StakeOutOfRange();
        if (_recover(ticketHash(id, a, b, stake), ticketSig) != signer) revert BadSignature();

        Match storage m = matches[id];
        if (m.state == State.None) {
            m.a = a;
            m.b = b;
            m.stake = stake;
            m.state = State.Open;
        } else if (m.state != State.Open) {
            revert BadState();
        }

        if (msg.sender == a) {
            if (m.paidA) revert BadState();
            m.paidA = true;
        } else {
            if (m.paidB) revert BadState();
            m.paidB = true;
        }
        m.updatedAt = uint64(block.timestamp);

        if (!token.transferFrom(msg.sender, address(this), stake)) revert TransferFailed();
        emit Deposited(id, msg.sender, stake);

        if (m.paidA && m.paidB) {
            m.state = State.Locked;
            emit Locked(id, a, b, stake);
        }
    }

    /// @notice Pay out a locked match with the server-signed result. winner == address(0) means a tie.
    function settle(bytes32 id, address winner, bytes calldata resultSig) external {
        Match storage m = matches[id];
        if (m.state != State.Locked) revert BadState();
        if (winner != address(0) && winner != m.a && winner != m.b) revert NotPlayer();
        if (_recover(resultHash(id, winner), resultSig) != signer) revert BadSignature();

        m.state = State.Done;
        uint256 stake = m.stake;

        if (winner == address(0)) {
            _send(m.a, stake);
            _send(m.b, stake);
            emit Settled(id, address(0), 0, 0);
            return;
        }

        uint256 pot = stake * 2;
        uint256 fee = (pot * feeBps) / 10_000;
        _send(winner, pot - fee);
        if (fee > 0) _send(feeRecipient, fee);
        emit Settled(id, winner, pot - fee, fee);
    }

    /// @notice If only one player deposited and the other never did, the first gets their money back.
    ///         If a locked match never gets a result, both get their money back. Anyone can call.
    function refund(bytes32 id) external {
        Match storage m = matches[id];
        if (m.state == State.Open) {
            if (block.timestamp < m.updatedAt + joinTimeout) revert TooEarly();
        } else if (m.state == State.Locked) {
            if (block.timestamp < m.updatedAt + settleTimeout) revert TooEarly();
        } else {
            revert BadState();
        }
        m.state = State.Done;
        if (m.paidA) _send(m.a, m.stake);
        if (m.paidB) _send(m.b, m.stake);
        emit Refunded(id);
    }

    // ---------- hashes (what the server signs) ----------

    function ticketHash(bytes32 id, address a, address b, uint128 stake) public view returns (bytes32) {
        return keccak256(abi.encode("TICKET", block.chainid, address(this), id, a, b, stake));
    }

    function resultHash(bytes32 id, address winner) public view returns (bytes32) {
        return keccak256(abi.encode("RESULT", block.chainid, address(this), id, winner));
    }

    // ---------- admin ----------

    function setSigner(address s) external onlyOwner { signer = s; emit ConfigChanged(); }
    function setFeeRecipient(address r) external onlyOwner { feeRecipient = r; emit ConfigChanged(); }
    function setFee(uint16 bps) external onlyOwner {
        if (bps > MAX_FEE_BPS) revert StakeOutOfRange();
        feeBps = bps;
        emit ConfigChanged();
    }
    function setLimits(uint128 min_, uint128 max_) external onlyOwner { minStake = min_; maxStake = max_; emit ConfigChanged(); }
    function setTimeouts(uint64 join_, uint64 settle_) external onlyOwner { joinTimeout = join_; settleTimeout = settle_; emit ConfigChanged(); }
    function transferOwnership(address o) external onlyOwner { owner = o; emit ConfigChanged(); }

    // ---------- internal ----------

    function _send(address to, uint256 amount) private {
        if (!token.transfer(to, amount)) revert TransferFailed();
    }

    /// @dev EIP-191 personal_sign recovery (what ethers' wallet.signMessage(bytes32) produces).
    function _recover(bytes32 hash, bytes calldata sig) private pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        if (v < 27) v += 27;
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", hash));
        return ecrecover(digest, v, r, s);
    }
}
