// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, EnterpriseVault, IERC20 } from "../contracts/CommerceKernel.sol";

interface VmReleaseGateGaps {
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function warp(uint256 timestamp) external;
    function expectRevert() external;
}

contract ReleaseGateToken is IERC20 {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "insufficient balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "insufficient balance");
        require(allowance[from][msg.sender] >= amount, "insufficient allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Missing specification-level regressions for the release-gate audit.
contract ReleaseGateGapsTest {
    VmReleaseGateGaps private constant vm =
        VmReleaseGateGaps(address(uint160(uint256(keccak256("hevm cheat code")))));

    ReleaseGateToken private token;
    CommerceKernel private kernel;

    address[9] private owners = [
        address(0xA1),
        address(0xB1),
        address(0xC1),
        address(0xD1),
        address(0xE1),
        address(0xF1),
        address(0xA2),
        address(0xB2),
        address(0xC2)
    ];
    uint256[9] private businessIds;
    address private constant CUSTOMER = address(0xCAFE);

    function setUp() public {
        token = new ReleaseGateToken();
        kernel = new CommerceKernel(IERC20(address(token)));
        for (uint256 i; i < owners.length; ++i) {
            vm.prank(owners[i]);
            (businessIds[i],) = kernel.registerBusinessForSelf(keccak256(abi.encode("business", i)));
            vm.prank(owners[i]);
            kernel.setPolicy(businessIds[i], 1_000_000, 0);
        }
        token.mint(CUSTOMER, 1_000);
    }

    function testAuthorizedMilestoneRecipientSurvivesRevocationAndRemainderRefund() public {
        address operator = address(0x0F01);
        address recipient = kernel.vaultOf(businessIds[2]);
        bytes32 service = keccak256("scoped-milestone-service");
        vm.prank(owners[0]);
        kernel.grantOperatorWithCumulativeLimit(
            businessIds[0], operator, 100, 100, 100, uint64(block.timestamp + 1_000)
        );
        vm.prank(owners[0]);
        kernel.setQuoteServicePermission(businessIds[0], service, true);
        vm.prank(owners[0]);
        kernel.setQuoteRecipientPermission(businessIds[0], recipient, true);

        vm.prank(operator);
        bytes32 quoteId = kernel.createQuoteV2(
            businessIds[0],
            CUSTOMER,
            service,
            keccak256("milestone-input"),
            100,
            25,
            recipient,
            uint64(block.timestamp + 100),
            10,
            keccak256("milestone-quote")
        );
        bytes32 orderId = keccak256("milestone-order");
        vm.startPrank(CUSTOMER);
        token.approve(address(kernel), 100);
        kernel.fundOrder(quoteId, orderId);
        vm.stopPrank();

        // Later permission changes cannot substitute the recipient in funded terms.
        vm.prank(owners[0]);
        kernel.setQuoteRecipientPermission(businessIds[0], recipient, false);
        vm.prank(owners[0]);
        kernel.submitDelivery(orderId, keccak256("accepted-milestone-artifact"));
        vm.prank(CUSTOMER);
        kernel.acceptMilestone(orderId);

        require(token.balanceOf(recipient) == 25, "milestone did not pay immutable recipient");
        require(
            token.balanceOf(kernel.vaultOf(businessIds[0])) == 0, "milestone paid primary provider"
        );
        require(token.balanceOf(address(kernel)) == 75, "wrong restricted remainder");
        require(kernel.totalEscrow() == 75, "wrong milestone escrow liability");

        vm.warp(block.timestamp + 10);
        vm.prank(CUSTOMER);
        kernel.claimExpired(orderId);
        require(token.balanceOf(CUSTOMER) == 975, "refund did not return exact remainder");
        require(token.balanceOf(recipient) == 25, "refund reversed accepted milestone");
        require(token.balanceOf(address(kernel)) == 0, "escrow balance remains");
        require(kernel.totalEscrow() == 0, "escrow liability remains");
        require(
            kernel.orderStatus(orderId) == CommerceKernel.OrderStatus.Refunded, "wrong refund state"
        );
    }

    function testFinalAcceptanceRequiresFreshDeliveryAfterMilestone() public {
        address recipient = kernel.vaultOf(businessIds[2]);
        bytes32 orderId = _fundCustomerOrder(100, 25, recipient, "final-needs-delivery");
        vm.prank(owners[0]);
        kernel.submitDelivery(orderId, keccak256("milestone-only-delivery"));
        vm.prank(CUSTOMER);
        kernel.acceptMilestone(orderId);

        // PartiallyAccepted means another delivery is owed; the previous one is consumed.
        // The preceding delivery was consumed by milestone acceptance.
        vm.prank(CUSTOMER);
        vm.expectRevert();
        kernel.acceptFinal(orderId);
    }

    function testPurchaseDeadlineBranchesExpireAndReleaseExposure() public {
        bytes32 service = keccak256("purchase-deadline-service");
        vm.prank(owners[0]);
        kernel.setSupplierApproval(businessIds[0], businessIds[1], service, true);

        bytes32 notAccepted = keccak256("not-accepted");
        uint64 acceptBy = uint64(block.timestamp + 10);
        _commitPurchase(notAccepted, service, acceptBy, acceptBy + 10, 5, acceptBy + 30, false);
        vm.warp(acceptBy);
        vm.prank(owners[1]);
        vm.expectRevert();
        kernel.acceptPurchase(notAccepted);
        kernel.expirePendingPurchase(notAccepted);
        _assertCancelledAndReleased(notAccepted, false);

        bytes32 notDelivered = keccak256("not-delivered");
        acceptBy += 10;
        uint64 deliveryDeadline = acceptBy + 10;
        _commitPurchase(
            notDelivered, service, acceptBy, deliveryDeadline, 5, deliveryDeadline + 20, false
        );
        vm.warp(acceptBy - 1);
        vm.prank(owners[1]);
        kernel.acceptPurchase(notDelivered);
        vm.warp(deliveryDeadline);
        vm.prank(owners[1]);
        vm.expectRevert();
        kernel.deliverPurchase(notDelivered, keccak256("too-late"));
        kernel.expirePendingPurchase(notDelivered);
        _assertCancelledAndReleased(notDelivered, false);

        bytes32 notAcceptedAfterDelivery = keccak256("not-accepted-after-delivery");
        acceptBy = deliveryDeadline + 10;
        deliveryDeadline = acceptBy + 10;
        _commitPurchase(
            notAcceptedAfterDelivery,
            service,
            acceptBy,
            deliveryDeadline,
            5,
            deliveryDeadline + 20,
            false
        );
        vm.prank(owners[1]);
        kernel.acceptPurchase(notAcceptedAfterDelivery);
        vm.prank(owners[1]);
        kernel.deliverPurchase(notAcceptedAfterDelivery, keccak256("timely-delivery"));
        uint64 acceptanceDeadline = acceptBy - 5;
        vm.warp(acceptanceDeadline);
        vm.prank(owners[0]);
        vm.expectRevert();
        kernel.acceptDeliveredPurchase(notAcceptedAfterDelivery);
        kernel.expirePendingPurchase(notAcceptedAfterDelivery);
        _assertCancelledAndReleased(notAcceptedAfterDelivery, false);
    }

    function testSupplierConsentRevokedBeforeAcceptanceReleasesPendingExposure() public {
        bytes32 service = keccak256("revoked-supplier-service");
        vm.prank(owners[0]);
        kernel.setSupplierApproval(businessIds[0], businessIds[1], service, true);
        bytes32 purchaseId = keccak256("revoked-before-acceptance");
        _commitPurchase(
            purchaseId,
            service,
            uint64(block.timestamp + 100),
            uint64(block.timestamp + 200),
            10,
            uint64(block.timestamp + 500),
            false
        );
        vm.prank(owners[0]);
        kernel.setSupplierApproval(businessIds[0], businessIds[1], service, false);

        vm.prank(owners[1]);
        vm.expectRevert();
        kernel.acceptPurchase(purchaseId);
        vm.prank(owners[0]);
        kernel.cancelPendingPurchase(purchaseId);
        _assertCancelledAndReleased(purchaseId, false);
    }

    function testMultipleImmediateReservationsRemainCoveredThroughExpiry() public {
        _depositVault(owners[0], businessIds[0], 100);
        vm.prank(owners[0]);
        kernel.setPolicy(businessIds[0], 1_000, 10);
        bytes32 service = keccak256("reserved-immediate-service");
        vm.prank(owners[0]);
        kernel.setSupplierApproval(businessIds[0], businessIds[1], service, true);

        bytes32 first = keccak256("first-reservation");
        bytes32 second = keccak256("second-reservation");
        uint64 acceptBy = uint64(block.timestamp + 100);
        uint64 deliveryDeadline = uint64(block.timestamp + 200);
        _commitPurchase(
            first, service, acceptBy, deliveryDeadline, 5, uint64(block.timestamp + 500), true, 50
        );
        _commitPurchase(
            second, service, acceptBy, deliveryDeadline, 5, uint64(block.timestamp + 500), true, 40
        );
        require(kernel.reservedImmediate(businessIds[0]) == 90, "aggregate reserve mismatch");
        require(kernel.freeCash(businessIds[0]) == 0, "reserved cash exposed as free");

        vm.prank(owners[0]);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            keccak256("unfunded-third-reservation"),
            businessIds[0],
            businessIds[1],
            1,
            acceptBy,
            deliveryDeadline,
            5,
            uint64(block.timestamp + 500),
            service,
            keccak256("third-reservation-input"),
            true
        );
        require(
            kernel.reservedImmediate(businessIds[0]) == 90, "failed commitment changed reservations"
        );

        vm.prank(owners[1]);
        kernel.cancelPendingPurchase(second);
        require(
            kernel.reservedImmediate(businessIds[0]) == 50, "cancel did not release exact reserve"
        );
        require(kernel.freeCash(businessIds[0]) == 40, "wrong free cash after cancellation");
        address debtorVault = kernel.vaultOf(businessIds[0]);
        vm.prank(owners[0]);
        EnterpriseVault(debtorVault).withdrawFree(owners[0], 40);

        vm.prank(owners[1]);
        kernel.acceptPurchase(first);
        vm.prank(owners[1]);
        kernel.deliverPurchase(first, keccak256("immediate-delivery"));
        vm.warp(block.timestamp + 5);
        kernel.expirePendingPurchase(first);
        require(kernel.reservedImmediate(businessIds[0]) == 0, "expiry left an immediate reserve");
        require(
            kernel.freeCash(businessIds[0]) == 50, "expired reservation did not restore free cash"
        );
        require(token.balanceOf(kernel.vaultOf(businessIds[1])) == 0, "expired work was paid");
        _assertCancelledAndReleased(first, false);
        _assertCancelledAndReleased(second, false);
    }

    function testExpiredClearingConsentCannotExecute() public {
        bytes32[] memory ids = _createThreePartyCycle();
        uint64 expiry = uint64(block.timestamp + 10);
        bytes32 salt = keccak256("expired-clearing-consent");
        _approveParticipants(ids, expiry, salt, 3);
        vm.warp(expiry);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        for (uint256 i; i < ids.length; ++i) {
            require(
                kernel.purchaseStatus(ids[i]) == CommerceKernel.PurchaseStatus.Accepted,
                "expiry changed debt"
            );
        }
        (, uint256 openA) = kernel.businessExposure(businessIds[0]);
        (, uint256 openB) = kernel.businessExposure(businessIds[1]);
        (, uint256 openC) = kernel.businessExposure(businessIds[2]);
        require(openA == 45 && openB == 25 && openC == 15, "expiry changed open exposure");
    }

    function testClearingAllowsEightDistinctParticipants() public {
        bytes32[] memory ids = _createStarGraph(8);
        uint64 expiry = uint64(block.timestamp + 100);
        bytes32 salt = keccak256("eight-participant-boundary");
        _approveParticipants(ids, expiry, salt, 8);
        kernel.executeBatch(ids, expiry, salt);
        for (uint256 i; i < ids.length; ++i) {
            require(
                kernel.purchaseStatus(ids[i]) == CommerceKernel.PurchaseStatus.Cleared,
                "8-party debt open"
            );
        }
    }

    function testClearingRejectsMoreThanEightDistinctParticipants() public {
        bytes32[] memory ids = _createStarGraph(9);
        uint64 expiry = uint64(block.timestamp + 100);
        bytes32 salt = keccak256("nine-participant-limit");
        _approveParticipants(ids, expiry, salt, 9);

        // The specification caps a clearing batch at eight distinct registered vaults.
        // This expected revert currently fails because executeBatch accepts nine.
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        for (uint256 i; i < ids.length; ++i) {
            require(
                kernel.purchaseStatus(ids[i]) == CommerceKernel.PurchaseStatus.Accepted,
                "rejected batch changed debt"
            );
        }
    }

    function _fundCustomerOrder(
        uint256 price,
        uint256 milestone,
        address recipient,
        string memory saltText
    )
        private
        returns (bytes32 orderId)
    {
        bytes32 service = keccak256(abi.encode("order-service", saltText));
        vm.prank(owners[0]);
        bytes32 quoteId = kernel.createQuoteV2(
            businessIds[0],
            CUSTOMER,
            service,
            keccak256(abi.encode("input", saltText)),
            price,
            milestone,
            recipient,
            uint64(block.timestamp + 100),
            10,
            keccak256(bytes(saltText))
        );
        orderId = keccak256(abi.encode("order", saltText));
        vm.startPrank(CUSTOMER);
        token.approve(address(kernel), price);
        kernel.fundOrder(quoteId, orderId);
        vm.stopPrank();
    }

    function _commitPurchase(
        bytes32 purchaseId,
        bytes32 service,
        uint64 acceptBy,
        uint64 deliveryDeadline,
        uint64 acceptanceWindow,
        uint64 dueDate,
        bool immediate
    )
        private
    {
        _commitPurchase(
            purchaseId,
            service,
            acceptBy,
            deliveryDeadline,
            acceptanceWindow,
            dueDate,
            immediate,
            10
        );
    }

    function _commitPurchase(
        bytes32 purchaseId,
        bytes32 service,
        uint64 acceptBy,
        uint64 deliveryDeadline,
        uint64 acceptanceWindow,
        uint64 dueDate,
        bool immediate,
        uint256 amount
    )
        private
    {
        vm.prank(owners[0]);
        kernel.commitPurchaseV2(
            purchaseId,
            businessIds[0],
            businessIds[1],
            amount,
            acceptBy,
            deliveryDeadline,
            acceptanceWindow,
            dueDate,
            service,
            keccak256(abi.encode(purchaseId, "input")),
            immediate
        );
    }

    function _assertCancelledAndReleased(bytes32 purchaseId, bool immediate) private view {
        require(
            kernel.purchaseStatus(purchaseId) == CommerceKernel.PurchaseStatus.Cancelled,
            "purchase not cancelled"
        );
        (uint256 pending,) = kernel.businessExposure(businessIds[0]);
        // Individual test calls use this helper only after all same-debtor commitments are released.
        require(pending == 0, "pending exposure remains");
        if (immediate) {
            require(kernel.reservedImmediate(businessIds[0]) == 0, "immediate reserve remains");
        }
    }

    function _createStarGraph(uint256 participantCount) private returns (bytes32[] memory ids) {
        ids = new bytes32[](participantCount - 1);
        for (uint256 i = 1; i < participantCount; ++i) {
            bytes32 service = keccak256(abi.encode("star-service", i));
            bytes32 id = bytes32(i);
            vm.prank(owners[0]);
            kernel.setSupplierApproval(businessIds[0], businessIds[i], service, true);
            _commitForParties(id, businessIds[0], businessIds[i], owners[0], service, 1);
            vm.prank(owners[i]);
            kernel.acceptPurchase(id);
            vm.prank(owners[i]);
            kernel.deliverPurchase(id, keccak256(abi.encode("star-delivery", i)));
            vm.prank(owners[0]);
            kernel.acceptDeliveredPurchase(id);
            ids[i - 1] = id;
        }
        _depositVault(owners[0], businessIds[0], participantCount - 1);
    }

    function _createThreePartyCycle() private returns (bytes32[] memory ids) {
        ids = new bytes32[](3);
        ids[0] = bytes32(uint256(1001));
        ids[1] = bytes32(uint256(1002));
        ids[2] = bytes32(uint256(1003));
        _createAcceptedDebt(ids[0], 0, 1, 45);
        _createAcceptedDebt(ids[1], 1, 2, 25);
        _createAcceptedDebt(ids[2], 2, 0, 15);
    }

    function _createAcceptedDebt(
        bytes32 id,
        uint256 debtor,
        uint256 creditor,
        uint256 amount
    )
        private
    {
        bytes32 service = keccak256(abi.encode("cycle-service", id));
        vm.prank(owners[debtor]);
        kernel.setSupplierApproval(businessIds[debtor], businessIds[creditor], service, true);
        _commitForParties(
            id, businessIds[debtor], businessIds[creditor], owners[debtor], service, amount
        );
        vm.prank(owners[creditor]);
        kernel.acceptPurchase(id);
        vm.prank(owners[creditor]);
        kernel.deliverPurchase(id, keccak256(abi.encode("cycle-delivery", id)));
        vm.prank(owners[debtor]);
        kernel.acceptDeliveredPurchase(id);
    }

    function _commitForParties(
        bytes32 id,
        uint256 debtorBusinessId,
        uint256 creditorBusinessId,
        address debtorOwner,
        bytes32 service,
        uint256 amount
    )
        private
    {
        vm.prank(debtorOwner);
        kernel.commitPurchaseV2(
            id,
            debtorBusinessId,
            creditorBusinessId,
            amount,
            uint64(block.timestamp + 100),
            uint64(block.timestamp + 200),
            50,
            uint64(block.timestamp + 500),
            service,
            keccak256(abi.encode(id, "input")),
            false
        );
    }

    function _approveParticipants(
        bytes32[] memory ids,
        uint64 expiry,
        bytes32 salt,
        uint256 participantCount
    )
        private
    {
        for (uint256 i; i < participantCount; ++i) {
            vm.prank(owners[i]);
            kernel.approveBatch(ids, expiry, salt);
        }
    }

    function _depositVault(address owner, uint256 businessId, uint256 amount) private {
        token.mint(owner, amount);
        address vault = kernel.vaultOf(businessId);
        vm.startPrank(owner);
        token.approve(vault, amount);
        EnterpriseVault(vault).deposit(amount);
        vm.stopPrank();
    }
}
