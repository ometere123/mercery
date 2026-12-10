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
    uint256 public kernelReserved;

    error Unauthorized();
    error InsufficientFreeCash();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event KernelTransfer(address indexed to, uint256 amount);
    event KernelReservationUpdated(uint256 amount);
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
        if (amount + kernelReserved > token.balanceOf(address(this))) revert InsufficientFreeCash();
        reserveFloor = amount;
        emit ReserveFloorUpdated(amount);
    }

    function freeCash() public view returns (uint256) {
        uint256 balance = token.balanceOf(address(this));
        uint256 unrestricted = balance > reserveFloor ? balance - reserveFloor : 0;
        return unrestricted > kernelReserved ? unrestricted - kernelReserved : 0;
    }

    function setKernelReserved(uint256 amount) external onlyKernel {
        uint256 balance = token.balanceOf(address(this));
        uint256 unrestricted = balance > reserveFloor ? balance - reserveFloor : 0;
        if (amount > unrestricted) revert InsufficientFreeCash();
        kernelReserved = amount;
        emit KernelReservationUpdated(amount);
    }

    function withdrawFree(address to, uint256 amount) external onlyOwner {
        if (amount > freeCash()) revert InsufficientFreeCash();
        SafeToken.transfer(token, to, amount);
        emit Withdrawn(to, amount);
    }

    function kernelTransfer(address to, uint256 amount) external onlyKernel {
        if (amount > freeCash()) revert InsufficientFreeCash();
        SafeToken.transfer(token, to, amount);
        emit KernelTransfer(to, amount);
    }

    function kernelTransferReserved(address to, uint256 amount) external onlyKernel {
        if (amount > kernelReserved) revert InsufficientFreeCash();
        uint256 balance = token.balanceOf(address(this));
        if (balance < reserveFloor + amount) revert InsufficientFreeCash();
        kernelReserved -= amount;
        SafeToken.transfer(token, to, amount);
        emit KernelTransfer(to, amount);
        emit KernelReservationUpdated(kernelReserved);
    }
}

contract CommerceKernel {
    using SafeToken for IERC20;

    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant QUOTE_TERMS_TYPEHASH = keccak256(
        "QuoteTerms(uint256 providerBusinessId,address payer,bytes32 serviceId,bytes32 inputHash,uint256 price,uint256 milestoneAmount,address milestoneRecipient,address tokenAddress,uint64 deliveryDeadline,uint64 acceptanceWindow,bytes32 salt)"
    );
    bytes32 private constant NAME_HASH = keccak256("MERCERY CommerceKernel");
    bytes32 private constant VERSION_HASH = keccak256("2");
    uint256 private constant SECP256K1_HALF_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    IERC20 public immutable token;
    address public immutable admin;
    uint256 public nextBusinessId = 1;
    uint256 public totalEscrow;
    uint256 private _entered;

    enum PurchaseStatus {
        None,
        Committed,
        SupplierAccepted,
        Delivered,
        Accepted,
        DirectSettled,
        Cleared,
        Cancelled,
        Resolved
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
        uint64 acceptanceWindow;
        address milestoneRecipient;
        bytes32 salt;
        bool funded;
    }

    struct QuoteTerms {
        uint256 providerBusinessId;
        address payer;
        bytes32 serviceId;
        bytes32 inputHash;
        uint256 price;
        uint256 milestoneAmount;
        address milestoneRecipient;
        address tokenAddress;
        uint64 deliveryDeadline;
        uint64 acceptanceWindow;
        bytes32 salt;
    }

    struct Order {
        bytes32 quoteId;
        address payer;
        uint256 providerBusinessId;
        uint256 price;
        uint256 milestoneAmount;
        address milestoneRecipient;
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
        // Contractual due target for reporting; an accepted overdue debt remains payable.
        uint64 dueDate;
        uint64 acceptBy;
        uint64 deliveryDeadline;
        uint64 acceptanceDeadline;
        uint64 acceptanceWindow;
        bytes32 serviceId;
        bytes32 inputHash;
        bytes32 deliveryHash;
        uint256 reservedAmount;
        uint256 resolutionAmount;
        bool immediate;
        bool debtorResolutionApproved;
        bool creditorResolutionApproved;
        PurchaseStatus status;
    }

    mapping(uint256 => Business) public businesses;
    mapping(address => uint256) public businessOfOwner;
    mapping(address => uint256) public businessOfVault;
    mapping(bytes32 => Quote) public quotes;
    mapping(bytes32 => address) private quoteOperator;
    mapping(bytes32 => uint256) private quoteOperatorEpoch;
    mapping(bytes32 => Order) public orders;
    mapping(bytes32 => Purchase) public purchases;
    mapping(bytes32 => mapping(uint256 => bool)) public batchApprovals;
    mapping(bytes32 => mapping(uint256 => uint256)) public batchApprovalEpoch;
    mapping(uint256 => mapping(uint256 => mapping(bytes32 => bool))) public approvedSuppliers;
    mapping(uint256 => mapping(bytes32 => bool)) public quoteServicePermission;
    mapping(uint256 => mapping(address => bool)) public quoteRecipientPermission;
    mapping(uint256 => uint256) public reservedImmediate;
    mapping(uint256 => uint256) public operatorCumulativeCap;
    mapping(uint256 => uint256) public operatorCumulativeCommitted;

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
    event QuoteServicePermissionUpdated(uint256 indexed businessId, bytes32 indexed serviceId, bool allowed);
    event QuoteRecipientPermissionUpdated(uint256 indexed businessId, address indexed recipient, bool allowed);
    event OperatorGranted(
        uint256 indexed businessId,
        address indexed operator,
        uint256 perPurchaseCap,
        uint256 exposureCap,
        uint64 expiry,
        uint256 epoch
    );
    event OperatorRevoked(uint256 indexed businessId, uint256 epoch);
    event SupplierApprovalUpdated(uint256 indexed debtor, uint256 indexed creditor, bytes32 indexed serviceId, bool approved);
    event BusinessStatusUpdated(uint256 indexed businessId, bool active);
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
    event PurchaseDelivered(bytes32 indexed purchaseId, bytes32 deliveryHash);
    event PurchaseCancelled(bytes32 indexed purchaseId, uint256 releasedExposure, uint256 releasedReserve);
    event PurchaseResolved(bytes32 indexed purchaseId, uint256 payment, uint256 discharged);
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
        return _registerBusiness(owner_, nameHash);
    }

    function registerBusinessForSelf(bytes32 nameHash) external returns (uint256 id, address vault) {
        return _registerBusiness(msg.sender, nameHash);
    }

    function _registerBusiness(address owner_, bytes32 nameHash) internal returns (uint256 id, address vault) {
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

    function setQuoteServicePermission(uint256 businessId, bytes32 serviceId, bool allowed) external {
        Business storage provider = _business(businessId);
        if (msg.sender != provider.owner || serviceId == bytes32(0)) revert Unauthorized();
        quoteServicePermission[businessId][serviceId] = allowed;
        emit QuoteServicePermissionUpdated(businessId, serviceId, allowed);
    }

    function setQuoteRecipientPermission(uint256 businessId, address recipient, bool allowed) external {
        Business storage provider = _business(businessId);
        if (msg.sender != provider.owner || recipient == address(0)) revert Unauthorized();
        quoteRecipientPermission[businessId][recipient] = allowed;
        emit QuoteRecipientPermissionUpdated(businessId, recipient, allowed);
    }

    function setPolicy(uint256 businessId, uint256 creditCap, uint256 reserveFloor) external {
        Business storage b = _business(businessId);
        if (msg.sender != b.owner) revert Unauthorized();
        b.creditCap = creditCap;
        EnterpriseVault(b.vault).setReserveFloor(reserveFloor);
        emit PolicyUpdated(businessId, creditCap, reserveFloor);
    }

    function setBusinessActive(uint256 businessId, bool active) external onlyAdmin {
        Business storage b = businesses[businessId];
        if (b.owner == address(0)) revert InvalidTerms();
        b.active = active;
        emit BusinessStatusUpdated(businessId, active);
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
        operatorCumulativeCap[businessId] = exposureCap;
        operatorCumulativeCommitted[businessId] = 0;
        emit OperatorGranted(
            businessId, operator, perPurchaseCap, exposureCap, expiry, b.operatorEpoch
        );
    }

    function grantOperatorWithCumulativeLimit(
        uint256 businessId,
        address operator,
        uint256 perPurchaseCap,
        uint256 exposureCap,
        uint256 cumulativeCap,
        uint64 expiry
    ) external {
        Business storage b = _business(businessId);
        if (msg.sender != b.owner || operator == address(0) || expiry <= block.timestamp) {
            revert InvalidTerms();
        }
        b.operator = operator;
        b.operatorExpiry = expiry;
        b.operatorPerPurchaseCap = perPurchaseCap;
        b.operatorExposureCap = exposureCap;
        b.operatorEpoch++;
        operatorCumulativeCap[businessId] = cumulativeCap;
        operatorCumulativeCommitted[businessId] = 0;
        emit OperatorGranted(businessId, operator, perPurchaseCap, exposureCap, expiry, b.operatorEpoch);
    }

    function revokeOperator(uint256 businessId) external {
        Business storage b = _business(businessId);
        if (msg.sender != b.owner) revert Unauthorized();
        b.operator = address(0);
        b.operatorExpiry = 0;
        b.operatorEpoch++;
        emit OperatorRevoked(businessId, b.operatorEpoch);
    }

    function setSupplierApproval(
        uint256 debtorBusinessId,
        uint256 creditorBusinessId,
        bytes32 serviceId,
        bool approved
    ) external {
        Business storage debtor = _business(debtorBusinessId);
        _business(creditorBusinessId);
        if (msg.sender != debtor.owner || debtorBusinessId == creditorBusinessId || serviceId == bytes32(0)) {
            revert Unauthorized();
        }
        approvedSuppliers[debtorBusinessId][creditorBusinessId][serviceId] = approved;
        emit SupplierApprovalUpdated(debtorBusinessId, creditorBusinessId, serviceId, approved);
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
        if (acceptanceEnd <= deadline) revert InvalidTerms();
        quoteId = _createQuote(
            providerBusinessId,
            payer,
            serviceId,
            inputHash,
            price,
            milestoneAmount,
            deadline,
            acceptanceEnd - deadline,
            milestoneAmount == 0 ? address(0) : provider.vault,
            salt
        );
    }

    function createQuoteV2(
        uint256 providerBusinessId,
        address payer,
        bytes32 serviceId,
        bytes32 inputHash,
        uint256 price,
        uint256 milestoneAmount,
        address milestoneRecipient,
        uint64 deliveryDeadline,
        uint64 acceptanceWindow,
        bytes32 salt
    ) external returns (bytes32 quoteId) {
        quoteId = _createQuote(
            providerBusinessId,
            payer,
            serviceId,
            inputHash,
            price,
            milestoneAmount,
            deliveryDeadline,
            acceptanceWindow,
            milestoneRecipient,
            salt
        );
    }

    function _createQuote(
        uint256 providerBusinessId,
        address payer,
        bytes32 serviceId,
        bytes32 inputHash,
        uint256 price,
        uint256 milestoneAmount,
        uint64 deadline,
        uint64 acceptanceWindow,
        address milestoneRecipient,
        bytes32 salt
    ) internal returns (bytes32 quoteId) {
        Business storage provider = _business(providerBusinessId);
        if (
            !_isActor(provider, msg.sender) || payer == address(0) || price == 0
                || milestoneAmount > price || acceptanceWindow == 0
                || (milestoneAmount != 0 && milestoneRecipient == address(0))
                || serviceId == bytes32(0) || inputHash == bytes32(0) || salt == bytes32(0)
        ) revert Unauthorized();
        if (msg.sender != provider.owner) {
            if (
                !quoteServicePermission[providerBusinessId][serviceId]
                    || price > provider.operatorPerPurchaseCap
                    || (milestoneAmount != 0 && !quoteRecipientPermission[providerBusinessId][milestoneRecipient])
            ) revert Unauthorized();
        }
        if (deadline <= block.timestamp) revert InvalidTerms();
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
                acceptanceWindow,
                milestoneRecipient,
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
            acceptanceWindow: acceptanceWindow,
            milestoneRecipient: milestoneRecipient,
            salt: salt,
            funded: false
        });
        if (msg.sender != provider.owner) {
            quoteOperator[quoteId] = msg.sender;
            quoteOperatorEpoch[quoteId] = provider.operatorEpoch;
        }
        emit QuoteCreated(quoteId, providerBusinessId, price);
    }

    function fundOrder(bytes32 quoteId, bytes32 orderId) external nonReentrant {
        _fundOrder(quoteId, orderId);
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this))
        );
    }

    function quoteDigest(QuoteTerms calldata terms) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                QUOTE_TERMS_TYPEHASH,
                terms.providerBusinessId,
                terms.payer,
                terms.serviceId,
                terms.inputHash,
                terms.price,
                terms.milestoneAmount,
                terms.milestoneRecipient,
                terms.tokenAddress,
                terms.deliveryDeadline,
                terms.acceptanceWindow,
                terms.salt
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function fundOrderWithQuote(QuoteTerms calldata terms, bytes calldata signature, bytes32 orderId)
        external
        nonReentrant
        returns (bytes32 quoteId)
    {
        Business storage provider = _business(terms.providerBusinessId);
        if (
            terms.payer != msg.sender || terms.tokenAddress != address(token) || terms.price == 0
                || terms.milestoneAmount > terms.price || terms.acceptanceWindow == 0
                || (terms.milestoneAmount != 0 && terms.milestoneRecipient == address(0))
                || terms.deliveryDeadline <= block.timestamp || terms.serviceId == bytes32(0)
                || terms.inputHash == bytes32(0) || terms.salt == bytes32(0)
        ) revert InvalidTerms();
        quoteId = quoteDigest(terms);
        address signer = _recoverQuoteSigner(quoteId, signature);
        if (signer != provider.owner) {
            if (
                signer != provider.operator || block.timestamp >= provider.operatorExpiry
                    || !quoteServicePermission[terms.providerBusinessId][terms.serviceId]
                    || terms.price > provider.operatorPerPurchaseCap
                    || (terms.milestoneAmount != 0
                        && !quoteRecipientPermission[terms.providerBusinessId][terms.milestoneRecipient])
            ) revert Unauthorized();
        }
        if (quotes[quoteId].price != 0) revert InvalidTerms();
        quotes[quoteId] = Quote({
            providerBusinessId: terms.providerBusinessId,
            payer: terms.payer,
            serviceId: terms.serviceId,
            inputHash: terms.inputHash,
            price: terms.price,
            milestoneAmount: terms.milestoneAmount,
            deadline: terms.deliveryDeadline,
            acceptanceWindow: terms.acceptanceWindow,
            milestoneRecipient: terms.milestoneRecipient,
            salt: terms.salt,
            funded: false
        });
        emit QuoteCreated(quoteId, terms.providerBusinessId, terms.price);
        _fundOrder(quoteId, orderId);
    }

    function _fundOrder(bytes32 quoteId, bytes32 orderId) internal {
        Quote storage q = quotes[quoteId];
        if (orderId == bytes32(0) || q.price == 0 || q.funded || q.payer != msg.sender) revert InvalidTerms();
        if (block.timestamp >= q.deadline) revert Expired();
        if (orders[orderId].price != 0) revert InvalidTerms();
        address issuer = quoteOperator[quoteId];
        if (issuer != address(0)) {
            Business storage provider = _business(q.providerBusinessId);
            if (
                issuer != provider.operator || block.timestamp >= provider.operatorExpiry
                    || quoteOperatorEpoch[quoteId] != provider.operatorEpoch
                    || !quoteServicePermission[q.providerBusinessId][q.serviceId]
                    || q.price > provider.operatorPerPurchaseCap
                    || (q.milestoneAmount != 0 && !quoteRecipientPermission[q.providerBusinessId][q.milestoneRecipient])
            ) revert Unauthorized();
        }
        q.funded = true;
        orders[orderId] = Order({
            quoteId: quoteId,
            payer: msg.sender,
            providerBusinessId: q.providerBusinessId,
            price: q.price,
            milestoneAmount: q.milestoneAmount,
            milestoneRecipient: q.milestoneRecipient,
            released: 0,
            refunded: 0,
            deadline: q.deadline,
            acceptanceEnd: 0,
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

    function _recoverQuoteSigner(bytes32 digest, bytes calldata signature) internal pure returns (address signer) {
        if (signature.length != 65) revert Unauthorized();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > SECP256K1_HALF_ORDER || (v != 27 && v != 28)) revert Unauthorized();
        signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert Unauthorized();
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
        if (block.timestamp >= o.deadline) revert Expired();
        if (deliveryHash == bytes32(0)) revert InvalidTerms();
        uint256 acceptanceEnd = block.timestamp + quotes[o.quoteId].acceptanceWindow;
        if (acceptanceEnd > type(uint64).max) revert InvalidTerms();
        o.deliveryHash = deliveryHash;
        o.deliveredAt = uint64(block.timestamp);
        o.acceptanceEnd = uint64(acceptanceEnd);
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
        if (block.timestamp >= o.acceptanceEnd) revert Expired();
        if (o.milestoneAmount == 0 || o.milestoneRecipient == address(0)) revert InvalidState();
        o.milestoneAccepted = true;
        _releaseOrderTo(o, o.milestoneRecipient, o.milestoneAmount);
        if (o.released == o.price) {
            o.status = OrderStatus.Completed;
            emit OrderCompleted(orderId, 0);
        } else {
            o.status = OrderStatus.PartiallyAccepted;
        }
        emit MilestoneAccepted(orderId, o.milestoneAmount);
    }

    function acceptFinal(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (
            o.price == 0 || o.payer != msg.sender
                || o.status != OrderStatus.Delivered
                || (o.milestoneAmount != 0 && !o.milestoneAccepted)
        ) {
            revert Unauthorized();
        }
        if (block.timestamp >= o.acceptanceEnd) revert Expired();
        uint256 amount = o.price - o.released;
        _releaseOrder(o, amount);
        o.status = OrderStatus.Completed;
        emit OrderCompleted(orderId, amount);
    }

    function claimExpired(bytes32 orderId) external nonReentrant {
        Order storage o = orders[orderId];
        if (o.price == 0 || o.payer != msg.sender || o.status == OrderStatus.Completed || o.status == OrderStatus.Refunded) {
            revert Unauthorized();
        }
        bool deliveryMissed = o.status == OrderStatus.Funded && block.timestamp >= o.deadline;
        bool acceptanceMissed =
            (o.status == OrderStatus.Delivered || o.status == OrderStatus.PartiallyAccepted)
                && o.acceptanceEnd != 0 && block.timestamp >= o.acceptanceEnd;
        if (!deliveryMissed && !acceptanceMissed) revert Expired();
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
        _commitPurchase(
            purchaseId,
            debtorBusinessId,
            creditorBusinessId,
            amount,
            dueDate,
            dueDate,
            dueDate,
            1 days,
            serviceId,
            inputHash,
            false
        );
    }

    function commitPurchaseV2(
        bytes32 purchaseId,
        uint256 debtorBusinessId,
        uint256 creditorBusinessId,
        uint256 amount,
        uint64 acceptBy,
        uint64 deliveryDeadline,
        uint64 acceptanceWindow,
        uint64 dueDate,
        bytes32 serviceId,
        bytes32 inputHash,
        bool immediate
    ) external {
        _commitPurchase(
            purchaseId,
            debtorBusinessId,
            creditorBusinessId,
            amount,
            acceptBy,
            deliveryDeadline,
            acceptanceWindow,
            dueDate,
            serviceId,
            inputHash,
            immediate
        );
    }

    function _commitPurchase(
        bytes32 purchaseId,
        uint256 debtorBusinessId,
        uint256 creditorBusinessId,
        uint256 amount,
        uint64 acceptBy,
        uint64 deliveryDeadline,
        uint64 acceptanceWindow,
        uint64 dueDate,
        bytes32 serviceId,
        bytes32 inputHash,
        bool immediate
    ) internal {
        Business storage debtor = _business(debtorBusinessId);
        Business storage creditor = _business(creditorBusinessId);
        if (
            purchaseId == bytes32(0) || purchases[purchaseId].amount != 0
                || debtorBusinessId == creditorBusinessId
        ) {
            revert InvalidTerms();
        }
        if (!_isActor(debtor, msg.sender) || !creditor.active || amount == 0) {
            revert Unauthorized();
        }
        if (
            acceptBy <= block.timestamp || deliveryDeadline < acceptBy || dueDate < deliveryDeadline
                || acceptanceWindow == 0
                || !approvedSuppliers[debtorBusinessId][creditorBusinessId][serviceId]
        ) revert InvalidTerms();
        uint256 cap = debtor.creditCap;
        if (cap == 0 || debtor.openExposure + debtor.pendingExposure + amount > cap) {
            revert LimitExceeded();
        }
        if (msg.sender == debtor.operator) {
            if (
                amount > debtor.operatorPerPurchaseCap
                    || debtor.openExposure + debtor.pendingExposure + amount > debtor.operatorExposureCap
                    || operatorCumulativeCap[debtorBusinessId] == 0
                    || operatorCumulativeCommitted[debtorBusinessId] + amount
                        > operatorCumulativeCap[debtorBusinessId]
            ) revert LimitExceeded();
            operatorCumulativeCommitted[debtorBusinessId] += amount;
        }
        uint256 reservedAmount;
        if (immediate) {
            EnterpriseVault vault = EnterpriseVault(debtor.vault);
            if (vault.freeCash() < amount) revert LimitExceeded();
            reservedAmount = amount;
            reservedImmediate[debtorBusinessId] += amount;
            vault.setKernelReserved(reservedImmediate[debtorBusinessId]);
        }
        debtor.pendingExposure += amount;
        purchases[purchaseId] = Purchase({
            debtorBusinessId: debtorBusinessId,
            creditorBusinessId: creditorBusinessId,
            amount: amount,
            dueDate: dueDate,
            acceptBy: acceptBy,
            deliveryDeadline: deliveryDeadline,
            acceptanceDeadline: 0,
            acceptanceWindow: acceptanceWindow,
            serviceId: serviceId,
            inputHash: inputHash,
            deliveryHash: bytes32(0),
            reservedAmount: reservedAmount,
            resolutionAmount: 0,
            immediate: immediate,
            debtorResolutionApproved: false,
            creditorResolutionApproved: false,
            status: PurchaseStatus.Committed
        });
        emit PurchaseCommitted(purchaseId, debtorBusinessId, creditorBusinessId, amount);
    }

    function acceptPurchase(bytes32 purchaseId) external {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Committed) revert InvalidState();
        if (block.timestamp >= p.acceptBy) revert Expired();
        Business storage creditor = _business(p.creditorBusinessId);
        if (msg.sender != creditor.owner) revert Unauthorized();
        if (!approvedSuppliers[p.debtorBusinessId][p.creditorBusinessId][p.serviceId]) revert InvalidTerms();
        p.status = PurchaseStatus.SupplierAccepted;
    }

    function deliverPurchase(bytes32 purchaseId, bytes32 deliveryHash) external {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.SupplierAccepted || deliveryHash == bytes32(0)) revert InvalidState();
        if (block.timestamp >= p.deliveryDeadline) revert Expired();
        uint256 acceptanceDeadline = block.timestamp + p.acceptanceWindow;
        if (acceptanceDeadline > type(uint64).max) revert InvalidTerms();
        Business storage creditor = _business(p.creditorBusinessId);
        if (!_isActor(creditor, msg.sender)) revert Unauthorized();
        p.deliveryHash = deliveryHash;
        p.acceptanceDeadline = uint64(acceptanceDeadline);
        p.status = PurchaseStatus.Delivered;
        emit PurchaseDelivered(purchaseId, deliveryHash);
    }

    function acceptDeliveredPurchase(bytes32 purchaseId) external nonReentrant {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Delivered) revert InvalidState();
        if (block.timestamp >= p.acceptanceDeadline) revert Expired();
        Business storage debtor = _knownBusiness(p.debtorBusinessId);
        if (!_isActor(debtor, msg.sender)) revert Unauthorized();
        debtor.pendingExposure -= p.amount;
        if (p.immediate) {
            reservedImmediate[p.debtorBusinessId] -= p.reservedAmount;
            EnterpriseVault(debtor.vault).kernelTransferReserved(
                _business(p.creditorBusinessId).vault, p.reservedAmount
            );
            p.reservedAmount = 0;
            p.status = PurchaseStatus.DirectSettled;
            emit DirectSettlement(purchaseId, p.amount);
        } else {
            debtor.openExposure += p.amount;
            p.status = PurchaseStatus.Accepted;
            emit ObligationAccepted(purchaseId, p.amount);
        }
    }

    function settleDirect(bytes32 purchaseId) external nonReentrant {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Accepted) revert InvalidState();
        Business storage debtor = _knownBusiness(p.debtorBusinessId);
        if (msg.sender != debtor.owner) revert Unauthorized();
        EnterpriseVault debtorVault = EnterpriseVault(debtor.vault);
        if (debtorVault.freeCash() < p.amount) revert LimitExceeded();
        debtor.openExposure -= p.amount;
        p.status = PurchaseStatus.DirectSettled;
        debtorVault.kernelTransfer(_knownBusiness(p.creditorBusinessId).vault, p.amount);
        emit DirectSettlement(purchaseId, p.amount);
    }

    function cancelPendingPurchase(bytes32 purchaseId) external {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Committed && p.status != PurchaseStatus.SupplierAccepted) {
            revert InvalidState();
        }
        Business storage debtor = _knownBusiness(p.debtorBusinessId);
        Business storage creditor = _knownBusiness(p.creditorBusinessId);
        if (msg.sender != debtor.owner && msg.sender != creditor.owner) revert Unauthorized();
        _releasePending(purchaseId, p);
    }

    function expirePendingPurchase(bytes32 purchaseId) external {
        Purchase storage p = purchases[purchaseId];
        if (p.status == PurchaseStatus.Committed) {
            if (block.timestamp < p.acceptBy) revert Expired();
        } else if (p.status == PurchaseStatus.SupplierAccepted) {
            if (block.timestamp < p.deliveryDeadline) revert Expired();
        } else if (p.status == PurchaseStatus.Delivered) {
            if (block.timestamp < p.acceptanceDeadline) revert Expired();
        } else {
            revert InvalidState();
        }
        _releasePending(purchaseId, p);
    }

    function _releasePending(bytes32 purchaseId, Purchase storage p) internal {
        Business storage debtor = _knownBusiness(p.debtorBusinessId);
        debtor.pendingExposure -= p.amount;
        uint256 releasedReserve = p.reservedAmount;
        if (releasedReserve != 0) {
            reservedImmediate[p.debtorBusinessId] -= releasedReserve;
            p.reservedAmount = 0;
            EnterpriseVault(debtor.vault).setKernelReserved(reservedImmediate[p.debtorBusinessId]);
        }
        p.status = PurchaseStatus.Cancelled;
        emit PurchaseCancelled(purchaseId, p.amount, releasedReserve);
    }

    function proposeMutualResolution(bytes32 purchaseId, uint256 payment) external {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Accepted || payment > p.amount) revert InvalidState();
        Business storage debtor = _knownBusiness(p.debtorBusinessId);
        Business storage creditor = _knownBusiness(p.creditorBusinessId);
        if (msg.sender != debtor.owner && msg.sender != creditor.owner) revert Unauthorized();
        if (p.resolutionAmount != payment) {
            p.resolutionAmount = payment;
            p.debtorResolutionApproved = false;
            p.creditorResolutionApproved = false;
        }
        if (msg.sender == debtor.owner) p.debtorResolutionApproved = true;
        else p.creditorResolutionApproved = true;
    }

    function approveMutualResolution(bytes32 purchaseId, uint256 payment) external nonReentrant {
        Purchase storage p = purchases[purchaseId];
        if (p.status != PurchaseStatus.Accepted || p.resolutionAmount != payment) revert InvalidState();
        Business storage debtor = _knownBusiness(p.debtorBusinessId);
        Business storage creditor = _knownBusiness(p.creditorBusinessId);
        if (msg.sender == debtor.owner) p.debtorResolutionApproved = true;
        else if (msg.sender == creditor.owner) p.creditorResolutionApproved = true;
        else revert Unauthorized();
        if (!p.debtorResolutionApproved || !p.creditorResolutionApproved) return;
        debtor.openExposure -= p.amount;
        p.status = PurchaseStatus.Resolved;
        if (payment != 0) EnterpriseVault(debtor.vault).kernelTransfer(creditor.vault, payment);
        emit PurchaseResolved(purchaseId, payment, p.amount);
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
        if (obligationIds.length == 0 || obligationIds.length > 16 || expiry <= block.timestamp) {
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
            if (p.amount > uint256(type(int256).max)) revert InvalidBatch();
            gross += p.amount;
            (participantCount,) = _addNet(
                participants, nets, participantCount, p.debtorBusinessId, -int256(p.amount)
            );
            (participantCount,) = _addNet(
                participants, nets, participantCount, p.creditorBusinessId, int256(p.amount)
            );
            if (participantCount > 8) revert InvalidBatch();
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
        return EnterpriseVault(_knownBusiness(businessId).vault).freeCash();
    }

    function purchaseStatus(bytes32 purchaseId) external view returns (PurchaseStatus) {
        return purchases[purchaseId].status;
    }

    function orderStatus(bytes32 orderId) external view returns (OrderStatus) {
        return orders[orderId].status;
    }

    function businessExposure(uint256 businessId) external view returns (uint256 pending, uint256 open) {
        Business storage b = _business(businessId);
        return (b.pendingExposure, b.openExposure);
    }

    function vaultOf(uint256 businessId) external view returns (address) {
        return _knownBusiness(businessId).vault;
    }

    function _releaseOrder(Order storage o, uint256 amount) internal {
        _releaseOrderTo(o, _business(o.providerBusinessId).vault, amount);
    }

    function _releaseOrderTo(Order storage o, address recipient, uint256 amount) internal {
        if (amount == 0 || o.released + amount > o.price - o.refunded) revert InvalidState();
        o.released += amount;
        totalEscrow -= amount;
        SafeToken.transfer(token, recipient, amount);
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
        b = _knownBusiness(id);
        if (!b.active) revert InvalidTerms();
    }

    function _knownBusiness(uint256 id) internal view returns (Business storage b) {
        b = businesses[id];
        if (b.owner == address(0)) revert InvalidTerms();
    }

    function _isActor(Business storage b, address actor) internal view returns (bool) {
        return actor == b.owner || (actor == b.operator && block.timestamp < b.operatorExpiry);
    }
}

