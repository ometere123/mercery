// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

library SafeToken {
    error TransferFailed();

    function transfer(IERC20 token, address to, uint256 amount) internal {
        (bool ok, bytes memory data) =
            address(token).call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function transferFrom(IERC20 token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = address(token)
            .call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}

contract EnterpriseVault {
    using SafeToken for IERC20;

    IERC20 public immutable token;
    address public immutable kernel;
    address public immutable owner;
    uint256 public reserveFloor;

    error Unauthorized();
    error InsufficientFreeCash();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event KernelTransfer(address indexed to, uint256 amount);
    event ReserveFloorUpdated(uint256 reserveFloor);

    constructor(IERC20 token_, address kernel_, address owner_) {
        token = token_;
        kernel = kernel_;
        owner = owner_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyKernel() {
        if (msg.sender != kernel) revert Unauthorized();
        _;
    }

    function deposit(uint256 amount) external onlyOwner {
        SafeToken.transferFrom(token, msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    function setReserveFloor(uint256 amount) external {
        if (msg.sender != owner && msg.sender != kernel) revert Unauthorized();
        reserveFloor = amount;
        emit ReserveFloorUpdated(amount);
    }

    function freeCash() public view returns (uint256) {
        uint256 balance = token.balanceOf(address(this));
        return balance > reserveFloor ? balance - reserveFloor : 0;
    }

    function withdrawFree(address to, uint256 amount) external onlyOwner {
        if (amount > freeCash()) revert InsufficientFreeCash();
        SafeToken.transfer(token, to, amount);
        emit Withdrawn(to, amount);
    }

    function kernelTransfer(address to, uint256 amount) external onlyKernel {
        if (amount > token.balanceOf(address(this))) revert InsufficientFreeCash();
        SafeToken.transfer(token, to, amount);
        emit KernelTransfer(to, amount);
    }
}

contract CommerceKernel {
    using SafeToken for IERC20;

    IERC20 public immutable token;
    address public immutable admin;
    uint256 public nextBusinessId = 1;
    uint256 public totalEscrow;
    uint256 private _entered;

    enum PurchaseStatus {
        None,
        Committed,
        Accepted,
        DirectSettled,
        Cleared,
        Cancelled
    }

    enum OrderStatus {
        None,
        Funded,
        Delivered,
        PartiallyAccepted,
        Completed,
        Refunded
    }

    struct Business {
        address owner;
        address vault;
        bytes32 nameHash;
        uint256 creditCap;
        uint256 openExposure;
        uint256 pendingExposure;
        address operator;
        uint64 operatorExpiry;
        uint256 operatorPerPurchaseCap;
        uint256 operatorExposureCap;
        uint256 operatorEpoch;
        bool active;
    }

    struct Quote {
        uint256 providerBusinessId;
        address payer;
        bytes32 serviceId;
        bytes32 inputHash;
        uint256 price;
        uint256 milestoneAmount;
        uint64 deadline;
        uint64 acceptanceEnd;
        bytes32 salt;
        bool funded;
    }

    struct Order {
        bytes32 quoteId;
        address payer;
        uint256 providerBusinessId;
        uint256 price;
        uint256 milestoneAmount;
        uint256 released;
        uint256 refunded;
        uint64 deadline;
        uint64 acceptanceEnd;
        bytes32 inputHash;
        bytes32 deliveryHash;
        uint64 deliveredAt;
        OrderStatus status;
        bool milestoneAccepted;
    }

    struct Purchase {
        uint256 debtorBusinessId;
        uint256 creditorBusinessId;
        uint256 amount;
        uint64 dueDate;
        bytes32 serviceId;
        bytes32 inputHash;
        PurchaseStatus status;
    }

    mapping(uint256 => Business) public businesses;
    mapping(address => uint256) public businessOfOwner;
    mapping(address => uint256) public businessOfVault;
    mapping(bytes32 => Quote) public quotes;
    mapping(bytes32 => Order) public orders;
    mapping(bytes32 => Purchase) public purchases;
    mapping(bytes32 => mapping(uint256 => bool)) public batchApprovals;
    mapping(bytes32 => mapping(uint256 => uint256)) public batchApprovalEpoch;

    error Unauthorized();
    error InvalidState();
    error InvalidTerms();
    error LimitExceeded();
    error InvalidBatch();
    error Expired();
    error Reentrancy();

    event BusinessRegistered(
        uint256 indexed businessId, address indexed owner, address vault, bytes32 nameHash
    );
    event PolicyUpdated(uint256 indexed businessId, uint256 creditCap, uint256 reserveFloor);
    event OperatorGranted(
        uint256 indexed businessId,
        address indexed operator,
        uint256 perPurchaseCap,
        uint256 exposureCap,
        uint64 expiry,
        uint256 epoch
    );
    event OperatorRevoked(uint256 indexed businessId, uint256 epoch);
    event QuoteCreated(bytes32 indexed quoteId, uint256 indexed providerBusinessId, uint256 price);
    event OrderFunded(bytes32 indexed orderId, bytes32 indexed quoteId, uint256 amount);
    event DeliverySubmitted(bytes32 indexed orderId, bytes32 deliveryHash);
    event MilestoneAccepted(bytes32 indexed orderId, uint256 amount);
    event OrderCompleted(bytes32 indexed orderId, uint256 amount);
    event OrderRefunded(bytes32 indexed orderId, uint256 amount);
    event PurchaseCommitted(
        bytes32 indexed purchaseId, uint256 indexed debtor, uint256 indexed creditor, uint256 amount
    );
    event ObligationAccepted(bytes32 indexed obligationId, uint256 amount);
    event DirectSettlement(bytes32 indexed obligationId, uint256 amount);
    event BatchApproved(bytes32 indexed batchHash, uint256 indexed businessId, uint256 epoch);
    event BatchRevoked(bytes32 indexed batchHash, uint256 indexed businessId, uint256 epoch);
    event BatchExecuted(bytes32 indexed batchHash, uint256 gross, uint256 residual);

    constructor(IERC20 token_) {
        token = token_;
        admin = msg.sender;
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_entered != 0) revert Reentrancy();
        _entered = 1;
        _;
        _entered = 0;
    }

    function registerBusiness(
        address owner_,
        bytes32 nameHash
    )
        external
        onlyAdmin
        returns (uint256 id, address vault)
    {
        if (owner_ == address(0) || businessOfOwner[owner_] != 0) revert InvalidTerms();
        id = nextBusinessId++;
        vault = address(new EnterpriseVault(token, address(this), owner_));
        businesses[id] = Business({
            owner: owner_,
            vault: vault,
            nameHash: nameHash,
            creditCap: 0,
            openExposure: 0,
            pendingExposure: 0,
            operator: address(0),
            operatorExpiry: 0,
            operatorPerPurchaseCap: 0,
            operatorExposureCap: 0,
            operatorEpoch: 1,
            active: true
        });
        businessOfOwner[owner_] = id;
        businessOfVault[vault] = id;
        emit BusinessRegistered(id, owner_, vault, nameHash);
    }

    function setPolicy(uint256 businessId, uint256 creditCap, uint256 reserveFloor) external {
        Business storage b = _business(businessId);
        if (msg.sender != b.owner) revert Unauthorized();
        b.creditCap = creditCap;
        EnterpriseVault(b.vault).setReserveFloor(reserveFloor);
        emit PolicyUpdated(businessId, creditCap, reserveFloor);
    }

    function grantOperator(
        uint256 businessId,
        address operator,
        uint256 perPurchaseCap,
        uint256 exposureCap,
        uint64 expiry
    )
        external
    {
        Business storage b = _business(businessId);
        if (msg.sender != b.owner || operator == address(0) || expiry <= block.timestamp) {
            revert InvalidTerms();
        }
        b.operator = operator;
        b.operatorExpiry = expiry;
        b.operatorPerPurchaseCap = perPurchaseCap;
        b.operatorExposureCap = exposureCap;
        b.operatorEpoch++;
        emit OperatorGranted(
            businessId, operator, perPurchaseCap, exposureCap, expiry, b.operatorEpoch
        );
    }

    function revokeOperator(uint256 businessId) external {
        Business storage b = _business(businessId);
        if (msg.sender != b.owner) revert Unauthorized();
        b.operator = address(0);
        b.operatorExpiry = 0;
        b.operatorEpoch++;
        emit OperatorRevoked(businessId, b.operatorEpoch);
    }

    function createQuote(
        uint256 providerBusinessId,
        address payer,
        bytes32 serviceId,
        bytes32 inputHash,
        uint256 price,
        uint256 milestoneAmount,
        uint64 deadline,
        uint64 acceptanceEnd,
        bytes32 salt
    )
        external
        returns (bytes32 quoteId)
    {
        Business storage provider = _business(providerBusinessId);
        if (
            msg.sender != provider.owner || payer == address(0) || price == 0
                || milestoneAmount > price
        ) {
            revert Unauthorized();
        }
        if (deadline <= block.timestamp || acceptanceEnd < deadline) revert InvalidTerms();
        quoteId = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                providerBusinessId,
                payer,
                serviceId,
                inputHash,
                price,
                milestoneAmount,
                deadline,
                acceptanceEnd,
                salt
            )
        );
        if (quotes[quoteId].price != 0) revert InvalidTerms();
        quotes[quoteId] = Quote({
            providerBusinessId: providerBusinessId,
            payer: payer,
            serviceId: serviceId,
            inputHash: inputHash,
            price: price,
            milestoneAmount: milestoneAmount,
            deadline: deadline,
            acceptanceEnd: acceptanceEnd,
            salt: salt,
            funded: false
        });
        emit QuoteCreated(quoteId, providerBusinessId, price);
    }

    function fundOrder(bytes32 quoteId, bytes32 orderId) external nonReentrant {
        Quote storage q = quotes[quoteId];
        if (q.price == 0 || q.funded || q.payer != msg.sender) revert InvalidTerms();
        if (block.timestamp > q.deadline) revert Expired();
        if (orders[orderId].price != 0) revert InvalidTerms();
        q.funded = true;
        orders[orderId] = Order({
            quoteId: quoteId,
            payer: msg.sender,
            providerBusinessId: q.providerBusinessId,
            price: q.price,
            milestoneAmount: q.milestoneAmount,
            released: 0,
            refunded: 0,
            deadline: q.deadline,
            acceptanceEnd: q.acceptanceEnd,
            inputHash: q.inputHash,
            deliveryHash: bytes32(0),
            deliveredAt: 0,
            status: OrderStatus.Funded,
            milestoneAccepted: false
        });
        SafeToken.transferFrom(token, msg.sender, address(this), q.price);
        totalEscrow += q.price;
        emit OrderFunded(orderId, quoteId, q.price);
    }

    function submitDelivery(bytes32 orderId, bytes32 deliveryHash) external {
        Order storage o = orders[orderId];
        if (
            o.price == 0
                || (o.status != OrderStatus.Funded && o.status != OrderStatus.PartiallyAccepted)
        ) {
            revert InvalidState();
        }
        Business storage provider = _business(o.providerBusinessId);
        if (!_isActor(provider, msg.sender)) revert Unauthorized();
        if (deliveryHash == bytes32(0)) revert InvalidTerms();
        o.deliveryHash = deliveryHash;
        o.deliveredAt = uint64(block.timestamp);
        o.status = OrderStatus.Delivered;
        emit DeliverySubmitted(orderId, deliveryHash);
    }

    function acceptMilestone(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (
            o.price == 0 || o.payer != msg.sender || o.status != OrderStatus.Delivered
                || o.milestoneAccepted
        ) {
            revert Unauthorized();
        }
        o.milestoneAccepted = true;
        _releaseOrder(o, o.milestoneAmount);
        o.status = OrderStatus.PartiallyAccepted;
        emit MilestoneAccepted(orderId, o.milestoneAmount);
    }

    function acceptFinal(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (
            o.price == 0 || o.payer != msg.sender || !o.milestoneAccepted
                || o.status != OrderStatus.PartiallyAccepted
        ) {
            revert Unauthorized();
        }
        uint256 amount = o.price - o.released;
        _releaseOrder(o, amount);
        o.status = OrderStatus.Completed;
        emit OrderCompleted(orderId, amount);
    }

    function claimExpired(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (
            o.price == 0 || o.payer != msg.sender || o.status == OrderStatus.Completed
                || o.status == OrderStatus.Refunded
        ) {
            revert Unauthorized();
        }
        if (block.timestamp <= o.deadline && block.timestamp <= o.acceptanceEnd) revert Expired();
        uint256 amount = o.price - o.released - o.refunded;
        if (amount == 0) revert InvalidState();
        o.refunded += amount;
        o.status = OrderStatus.Refunded;
        totalEscrow -= amount;
        SafeToken.transfer(token, o.payer, amount);
        emit OrderRefunded(orderId, amount);
    }

    function commitPurchase(
        bytes32 purchaseId,
        uint256 debtorBusinessId,
        uint256 creditorBusinessId,
        uint256 amount,
        uint64 dueDate,
        bytes32 serviceId,
        bytes32 inputHash
    )
        external
    {
        Business storage debtor = _business(debtorBusinessId);
        Business storage creditor = _business(creditorBusinessId);
        if (
            purchaseId == bytes32(0) || purchases[purchaseId].amount != 0
                || debtorBusinessId == creditorBusinessId
        ) {
            revert InvalidTerms();
        }
        if (
            !_isActor(debtor, msg.sender) || !creditor.active || amount == 0
                || dueDate <= block.timestamp
        ) {
            revert Unauthorized();
        }
        uint256 cap = debtor.creditCap;
        if (cap == 0 || debtor.openExposure + debtor.pendingExposure + amount > cap) {
            revert LimitExceeded();
        }
        if (msg.sender == debtor.operator && amount > debtor.operatorPerPurchaseCap) {
            revert LimitExceeded();
        }
        if (
            msg.sender == debtor.operator
                && debtor.openExposure + debtor.pendingExposure + amount
                    > debtor.operatorExposureCap
        ) {
            revert LimitExceeded();
        }
        debtor.pendingExposure += amount;
        purchases[purchaseId] = Purchase({
            debtorBusinessId: debtorBusinessId,
            creditorBusinessId: creditorBusinessId,
            amount: amount,
            dueDate: dueDate,
            serviceId: serviceId,
            inputHash: inputHash,
            status: PurchaseStatus.Committed
        });
        emit PurchaseCommitted(purchaseId, debtorBusinessId, creditorBusinessId, amount);
    }

    function acceptPurchase(bytes32 purchaseId) external {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Committed) revert InvalidState();
        Business storage creditor = _business(p.creditorBusinessId);
        if (msg.sender != creditor.owner) revert Unauthorized();
        Business storage debtor = _business(p.debtorBusinessId);
        debtor.pendingExposure -= p.amount;
        debtor.openExposure += p.amount;
        p.status = PurchaseStatus.Accepted;
        emit ObligationAccepted(purchaseId, p.amount);
    }

    function settleDirect(bytes32 purchaseId) external nonReentrant {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Accepted) revert InvalidState();
        Business storage debtor = _business(p.debtorBusinessId);
        if (msg.sender != debtor.owner) revert Unauthorized();
        EnterpriseVault debtorVault = EnterpriseVault(debtor.vault);
        if (debtorVault.freeCash() < p.amount) revert LimitExceeded();
        debtor.openExposure -= p.amount;
        p.status = PurchaseStatus.DirectSettled;
        debtorVault.kernelTransfer(_business(p.creditorBusinessId).vault, p.amount);
        emit DirectSettlement(purchaseId, p.amount);
    }

    function hashBatch(
        bytes32[] calldata obligationIds,
        uint64 expiry,
        bytes32 salt
    )
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(this), obligationIds, expiry, salt));
    }

    function approveBatch(bytes32[] calldata obligationIds, uint64 expiry, bytes32 salt) external {
        if (obligationIds.length == 0 || obligationIds.length > 16 || expiry <= block.timestamp) {
            revert InvalidBatch();
        }
        bytes32 batchHash = hashBatch(obligationIds, expiry, salt);
        uint256 callerBusiness = businessOfOwner[msg.sender];
        if (callerBusiness == 0) revert Unauthorized();
        bool participant;
        for (uint256 i; i < obligationIds.length; i++) {
            if (i != 0 && uint256(obligationIds[i]) <= uint256(obligationIds[i - 1])) {
                revert InvalidBatch();
            }
            Purchase storage p = purchases[obligationIds[i]];
            if (p.status != PurchaseStatus.Accepted) revert InvalidBatch();
            if (p.debtorBusinessId == callerBusiness || p.creditorBusinessId == callerBusiness) {
                participant = true;
            }
        }
        if (!participant) revert Unauthorized();
        batchApprovals[batchHash][callerBusiness] = true;
        batchApprovalEpoch[batchHash][callerBusiness] = businesses[callerBusiness].operatorEpoch;
        emit BatchApproved(batchHash, callerBusiness, businesses[callerBusiness].operatorEpoch);
    }

    function revokeBatch(bytes32 batchHash) external {
        uint256 businessId = businessOfOwner[msg.sender];
        if (businessId == 0 || !batchApprovals[batchHash][businessId]) revert Unauthorized();
        batchApprovals[batchHash][businessId] = false;
        batchApprovalEpoch[batchHash][businessId] = businesses[businessId].operatorEpoch;
        emit BatchRevoked(batchHash, businessId, businesses[businessId].operatorEpoch);
    }

    function executeBatch(
        bytes32[] calldata obligationIds,
        uint64 expiry,
        bytes32 salt
    )
        external
        nonReentrant
    {
        if (obligationIds.length == 0 || obligationIds.length > 16 || expiry < block.timestamp) {
            revert InvalidBatch();
        }
        bytes32 batchHash = hashBatch(obligationIds, expiry, salt);
        uint256[] memory participants = new uint256[](obligationIds.length * 2);
        int256[] memory nets = new int256[](obligationIds.length * 2);
        uint256 participantCount;
        uint256 gross;
        for (uint256 i; i < obligationIds.length; i++) {
            if (i != 0 && uint256(obligationIds[i]) <= uint256(obligationIds[i - 1])) {
                revert InvalidBatch();
            }
            Purchase storage p = purchases[obligationIds[i]];
            if (p.status != PurchaseStatus.Accepted) revert InvalidBatch();
            gross += p.amount;
            (participantCount,) = _addNet(
                participants, nets, participantCount, p.debtorBusinessId, -int256(p.amount)
            );
            (participantCount,) = _addNet(
                participants, nets, participantCount, p.creditorBusinessId, int256(p.amount)
            );
        }
        _sort(participants, nets, participantCount);
        uint256 residual;
        for (uint256 i; i < participantCount; i++) {
            if (!batchApprovals[batchHash][participants[i]]) revert InvalidBatch();
            if (
                batchApprovalEpoch[batchHash][participants[i]]
                    != businesses[participants[i]].operatorEpoch
            ) revert InvalidBatch();
            if (nets[i] < 0) {
                uint256 required = uint256(-nets[i]);
                if (EnterpriseVault(businesses[participants[i]].vault).freeCash() < required) {
                    revert LimitExceeded();
                }
                residual += required;
            }
        }
        uint256 debtorIndex;
        uint256 creditorIndex;
        while (debtorIndex < participantCount && creditorIndex < participantCount) {
            while (debtorIndex < participantCount && nets[debtorIndex] >= 0) debtorIndex++;
            while (creditorIndex < participantCount && nets[creditorIndex] <= 0) creditorIndex++;
            if (debtorIndex >= participantCount || creditorIndex >= participantCount) break;
            uint256 debit = uint256(-nets[debtorIndex]);
            uint256 credit = uint256(nets[creditorIndex]);
            uint256 amount = debit < credit ? debit : credit;
            EnterpriseVault(businesses[participants[debtorIndex]].vault)
                .kernelTransfer(businesses[participants[creditorIndex]].vault, amount);
            nets[debtorIndex] += int256(amount);
            nets[creditorIndex] -= int256(amount);
        }
        for (uint256 i; i < obligationIds.length; i++) {
            Purchase storage p = purchases[obligationIds[i]];
            p.status = PurchaseStatus.Cleared;
            businesses[p.debtorBusinessId].openExposure -= p.amount;
        }
        emit BatchExecuted(batchHash, gross, residual);
    }

    function freeCash(uint256 businessId) external view returns (uint256) {
        return EnterpriseVault(_business(businessId).vault).freeCash();
    }

    function vaultOf(uint256 businessId) external view returns (address) {
        return _business(businessId).vault;
    }

    function _releaseOrder(Order storage o, uint256 amount) internal {
        if (amount == 0 || o.released + amount > o.price - o.refunded) revert InvalidState();
        o.released += amount;
        totalEscrow -= amount;
        SafeToken.transfer(token, _business(o.providerBusinessId).vault, amount);
    }

    function _addNet(
        uint256[] memory participants,
        int256[] memory nets,
        uint256 count,
        uint256 businessId,
        int256 delta
    )
        internal
        pure
        returns (uint256 nextCount, bool inserted)
    {
        for (uint256 i; i < count; i++) {
            if (participants[i] == businessId) {
                nets[i] += delta;
                return (count, false);
            }
        }
        participants[count] = businessId;
        nets[count] = delta;
        return (count + 1, true);
    }

    function _sort(
        uint256[] memory participants,
        int256[] memory nets,
        uint256 count
    )
        internal
        pure
    {
        for (uint256 i = 1; i < count; i++) {
            uint256 key = participants[i];
            int256 value = nets[i];
            uint256 j = i;
            while (j > 0 && participants[j - 1] > key) {
                participants[j] = participants[j - 1];
                nets[j] = nets[j - 1];
                j--;
            }
            participants[j] = key;
            nets[j] = value;
        }
    }

    function _business(uint256 id) internal view returns (Business storage b) {
        b = businesses[id];
        if (!b.active) revert InvalidTerms();
    }

    function _isActor(Business storage b, address actor) internal view returns (bool) {
        return actor == b.owner || (actor == b.operator && block.timestamp <= b.operatorExpiry);
    }
}

