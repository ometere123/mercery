// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, EnterpriseVault, IERC20 } from "../contracts/CommerceKernel.sol";

interface Vm {
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function warp(uint256 timestamp) external;
    function expectRevert() external;
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
}

contract MockUSD8 {
    string public name = "tUSD8";
    string public symbol = "tUSD8";
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    address public blockedRecipient;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function blockRecipient(address recipient) external {
        blockedRecipient = recipient;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount && to != blockedRecipient);
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount && allowance[from][msg.sender] >= amount && to != blockedRecipient);
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
        return true;
    }
}

contract CommerceKernelTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    MockUSD8 internal token;
    CommerceKernel internal kernel;
    address internal a = address(0xA1);
    address internal b = address(0xB1);
    address internal c = address(0xC1);
    address internal customer = address(0xD1);
    address internal d = address(0xD2);
    address internal e = address(0xE2);
    uint256 internal aId;
    uint256 internal bId;
    uint256 internal cId;

    function setUp() public {
        token = new MockUSD8();
        kernel = new CommerceKernel(IERC20(address(token)));
        (aId,) = kernel.registerBusiness(a, keccak256("a"));
        (bId,) = kernel.registerBusiness(b, keccak256("b"));
        (cId,) = kernel.registerBusiness(c, keccak256("c"));
        vm.prank(a);
        kernel.setPolicy(aId, 1000, 0);
        vm.prank(b);
        kernel.setPolicy(bId, 1000, 0);
        vm.prank(c);
        kernel.setPolicy(cId, 1000, 0);
        token.mint(a, 300);
        token.mint(customer, 1200);
        vm.startPrank(a);
        token.approve(address(kernel), 0);
        vm.stopPrank();
    }

    function testOrderEscrowMilestoneAndFinal() public {
        uint64 deadline = uint64(block.timestamp + 1000);
        bytes32 quote;
        address milestoneRecipient = kernel.vaultOf(cId);
        vm.prank(a);
        quote = kernel.createQuoteV2(
            aId,
            customer,
            keccak256("report"),
            keccak256("input"),
            120,
            20,
            milestoneRecipient,
            deadline,
            1000,
            keccak256("q")
        );
        bytes32 orderId = keccak256("order");
        vm.startPrank(customer);
        token.approve(address(kernel), 120);
        kernel.fundOrder(quote, orderId);
        vm.stopPrank();
        vm.prank(a);
        kernel.submitDelivery(orderId, keccak256("artifact"));
        vm.prank(customer);
        kernel.acceptMilestone(orderId);
        require(token.balanceOf(kernel.vaultOf(cId)) == 20, "milestone recipient");
        require(token.balanceOf(kernel.vaultOf(aId)) == 0, "milestone leaked to provider");
        vm.prank(a);
        kernel.submitDelivery(orderId, keccak256("final-artifact"));
        vm.prank(customer);
        kernel.acceptFinal(orderId);
        require(token.balanceOf(address(kernel)) == 0, "escrow remains");
        require(token.balanceOf(kernel.vaultOf(aId)) == 100, "provider payout");
    }

    function testTimeoutRefundDoesNotPayTwice() public {
        uint64 deadline = uint64(block.timestamp + 10);
        uint64 acceptanceEnd = deadline + 10;
        bytes32 quote;
        vm.prank(a);
        quote = kernel.createQuote(
            aId,
            customer,
            keccak256("report"),
            keccak256("input"),
            120,
            20,
            deadline,
            acceptanceEnd,
            keccak256("q2")
        );
        vm.startPrank(customer);
        token.approve(address(kernel), 120);
        kernel.fundOrder(quote, keccak256("timeout"));
        vm.warp(block.timestamp + 11);
        kernel.claimExpired(keccak256("timeout"));
        vm.expectRevert();
        kernel.claimExpired(keccak256("timeout"));
        vm.stopPrank();
    }

    function testClearingUsesResidualLiquidity() public {
        bytes32[] memory ids = _prepareClearing();
        _fundOrder(10, 0, address(0), keccak256("restricted-customer-escrow"));
        uint256 restrictedEscrow = token.balanceOf(address(kernel));
        require(restrictedEscrow == 10 && kernel.totalEscrow() == 10, "restricted escrow fixture");
        vm.prank(a);
        vm.expectRevert();
        kernel.settleDirect(ids[0]);
        vm.prank(b);
        vm.expectRevert();
        kernel.settleDirect(ids[1]);
        vm.prank(c);
        vm.expectRevert();
        kernel.settleDirect(ids[2]);
        require(token.balanceOf(kernel.vaultOf(aId)) == 30, "debtor not exactly residual funded");
        require(token.balanceOf(kernel.vaultOf(bId)) == 0, "B had initial liquidity");
        require(token.balanceOf(kernel.vaultOf(cId)) == 0, "C had initial liquidity");
        require(token.balanceOf(kernel.vaultOf(aId)) == 30, "A initial liquidity differs from residual");
        require(token.balanceOf(kernel.vaultOf(bId)) == 0 && token.balanceOf(kernel.vaultOf(cId)) == 0, "creditors had liquidity");
        bytes32[] memory unsorted = new bytes32[](3);
        unsorted[0] = ids[2];
        unsorted[1] = ids[1];
        unsorted[2] = ids[0];
        // Intentionally unsorted input is rejected; the caller then uses canonical order.
        vm.prank(a);
        vm.expectRevert();
        kernel.approveBatch(unsorted, uint64(block.timestamp + 1000), keccak256("batch"));
        uint64 expiry = uint64(block.timestamp + 1000);
        bytes32 salt = keccak256("batch2");
        vm.prank(a);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(c);
        kernel.approveBatch(ids, expiry, salt);
        kernel.executeBatch(ids, expiry, salt);
        require(token.balanceOf(kernel.vaultOf(bId)) == 20, "b residual");
        require(token.balanceOf(kernel.vaultOf(cId)) == 10, "c residual");
        require(token.balanceOf(kernel.vaultOf(aId)) == 0, "a residual debit");
        require(token.balanceOf(address(kernel)) == restrictedEscrow, "clearing touched restricted escrow");
        require(kernel.totalEscrow() == restrictedEscrow, "escrow liability changed during clearing");
        (uint256 pending,) = kernel.businessExposure(aId);
        require(pending == 0, "pending exposure remains");
    }

    function testBatchRejectsInsufficientResidualLiquidity() public {
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = bytes32(uint256(1));
        ids[1] = bytes32(uint256(2));
        ids[2] = bytes32(uint256(3));
        _createAcceptedDeferred(ids[0], aId, bId, a, b, 45, keccak256("shortfall-a"), false);
        _createAcceptedDeferred(ids[1], bId, cId, b, c, 25, keccak256("shortfall-b"), false);
        _createAcceptedDeferred(ids[2], cId, aId, c, a, 15, keccak256("shortfall-c"), false);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("shortfall-batch");
        vm.prank(a);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(c);
        kernel.approveBatch(ids, expiry, salt);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        require(token.balanceOf(kernel.vaultOf(aId)) == 0, "failed batch debited A");
        require(token.balanceOf(kernel.vaultOf(bId)) == 0, "failed batch credited B");
        require(token.balanceOf(kernel.vaultOf(cId)) == 0, "failed batch credited C");
        require(kernel.purchaseStatus(ids[0]) == CommerceKernel.PurchaseStatus.Accepted, "failed batch discharged debt");
    }

    function testOperatorCumulativeLimitExpiryAndRevocation() public {
        address operator = address(0xE1);
        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(aId, operator, 10, 20, 15, uint64(block.timestamp + 1000));
        bytes32 service = keccak256("allowed-service");
        vm.prank(a);
        kernel.setSupplierApproval(aId, bId, service, true);
        vm.prank(operator);
        kernel.commitPurchaseV2(
            keccak256("first"), aId, bId, 10, uint64(block.timestamp + 100),
            uint64(block.timestamp + 200), 100, uint64(block.timestamp + 500),
            service, keccak256("i"), false
        );
        vm.prank(operator);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            keccak256("over-cumulative"), aId, bId, 6, uint64(block.timestamp + 100),
            uint64(block.timestamp + 200), 100, uint64(block.timestamp + 500),
            service, keccak256("i2"), false
        );
        vm.warp(block.timestamp + 1000);
        vm.prank(operator);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            keccak256("expired"), aId, bId, 1, uint64(block.timestamp + 100),
            uint64(block.timestamp + 200), 100, uint64(block.timestamp + 500),
            service, keccak256("i-expired"), false
        );
        vm.prank(a);
        kernel.revokeOperator(aId);
        vm.prank(operator);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            keccak256("revoked"), aId, bId, 1, uint64(block.timestamp + 100),
            uint64(block.timestamp + 200), 100, uint64(block.timestamp + 500),
            service, keccak256("i3"), false
        );
    }

    function testPublicEnterpriseRegistrationAndScopedOperatorQuote() public {
        vm.prank(customer);
        (uint256 customerBusiness, address customerVault) =
            kernel.registerBusinessForSelf(keccak256("customer enterprise"));
        require(customerBusiness == 4, "self registration id");
        require(kernel.businessOfOwner(customer) == customerBusiness, "self registration owner");
        require(kernel.businessOfVault(customerVault) == customerBusiness, "self registration vault");

        uint256 operatorKey = 0xE2;
        address operator = vm.addr(operatorKey);
        bytes32 service = keccak256("normalization-v1");
        address milestoneRecipient = kernel.vaultOf(cId);
        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(
            aId, operator, 100, 100, 100, uint64(block.timestamp + 1_000)
        );
        vm.prank(operator);
        vm.expectRevert();
        kernel.createQuoteV2(
            aId, customer, service, keccak256("input"), 90, 10, milestoneRecipient,
            uint64(block.timestamp + 500), 100, keccak256("salt-1")
        );

        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, true);
        vm.prank(operator);
        vm.expectRevert();
        kernel.createQuoteV2(
            aId, customer, service, keccak256("input"), 90, 10, milestoneRecipient,
            uint64(block.timestamp + 500), 100, keccak256("salt-2")
        );

        vm.prank(a);
        kernel.setQuoteRecipientPermission(aId, milestoneRecipient, true);
        vm.prank(operator);
        bytes32 quoteId = kernel.createQuoteV2(
            aId, customer, service, keccak256("input"), 90, 10, milestoneRecipient,
            uint64(block.timestamp + 500), 100, keccak256("salt-3")
        );
        (,,,,,,,, address recordedRecipient,,) = kernel.quotes(quoteId);
        require(recordedRecipient == milestoneRecipient, "operator changed approved recipient");

        CommerceKernel.QuoteTerms memory terms = CommerceKernel.QuoteTerms({
            providerBusinessId: aId,
            payer: customer,
            serviceId: service,
            inputHash: keccak256("signed-input"),
            price: 90,
            milestoneAmount: 10,
            milestoneRecipient: milestoneRecipient,
            tokenAddress: address(token),
            deliveryDeadline: uint64(block.timestamp + 500),
            acceptanceWindow: 100,
            salt: keccak256("signed-salt")
        });
        bytes32 signedQuoteId = kernel.quoteDigest(terms);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(operatorKey, signedQuoteId);
        bytes memory signature = abi.encodePacked(r, s, v);
        uint256 customerBefore = token.balanceOf(customer);
        vm.startPrank(customer);
        token.approve(address(kernel), terms.price);
        kernel.fundOrderWithQuote(terms, signature, keccak256("signed-order-1"));
        vm.stopPrank();
        require(token.balanceOf(customer) == customerBefore - terms.price, "signed quote exact debit");
        require(token.balanceOf(address(kernel)) == terms.price, "signed quote escrow");
        (,,,,,,,,,, bool signedFunded) = kernel.quotes(signedQuoteId);
        require(signedFunded, "signed quote not stored as funded");
        vm.startPrank(customer);
        vm.expectRevert();
        kernel.fundOrderWithQuote(terms, signature, keccak256("signed-order-2"));
        vm.stopPrank();
        require(token.balanceOf(customer) == customerBefore - terms.price, "quote replay charged payer");
    }

    function testOperatorQuoteSignatureExpiresImmediatelyOnRevocation() public {
        uint256 operatorKey = 0x7331;
        address operator = vm.addr(operatorKey);
        bytes32 service = keccak256("revocable-service");
        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(
            aId, operator, 100, 100, 100, uint64(block.timestamp + 1_000)
        );
        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, true);
        CommerceKernel.QuoteTerms memory terms = CommerceKernel.QuoteTerms({
            providerBusinessId: aId,
            payer: customer,
            serviceId: service,
            inputHash: keccak256("revoked-input"),
            price: 30,
            milestoneAmount: 0,
            milestoneRecipient: address(0),
            tokenAddress: address(token),
            deliveryDeadline: uint64(block.timestamp + 500),
            acceptanceWindow: 100,
            salt: keccak256("revoked-salt")
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(operatorKey, kernel.quoteDigest(terms));
        bytes memory signature = abi.encodePacked(r, s, v);
        vm.prank(a);
        kernel.revokeOperator(aId);
        uint256 customerBefore = token.balanceOf(customer);
        vm.startPrank(customer);
        token.approve(address(kernel), terms.price);
        vm.expectRevert();
        kernel.fundOrderWithQuote(terms, signature, keccak256("revoked-order"));
        vm.stopPrank();
        require(token.balanceOf(customer) == customerBefore, "revoked quote moved funds");
        require(kernel.totalEscrow() == 0, "revoked quote created escrow");
    }

    function testStoredOperatorQuotesRecheckAuthorizationAtFunding() public {
        uint256 operatorKey = 0x7332;
        address operator = vm.addr(operatorKey);
        bytes32 service = keccak256("stored-operator-service");
        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(
            aId, operator, 20, 100, 100, uint64(block.timestamp + 1_000)
        );
        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, true);

        vm.prank(operator);
        vm.expectRevert();
        kernel.createQuoteV2(
            aId, customer, service, keccak256("over-cap"), 30, 0, address(0),
            uint64(block.timestamp + 500), 100, keccak256("over-cap-salt")
        );

        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(
            aId, operator, 50, 100, 100, uint64(block.timestamp + 1_000)
        );
        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, true);
        vm.prank(operator);
        bytes32 revokedQuote = kernel.createQuoteV2(
            aId, customer, service, keccak256("revoked"), 30, 0, address(0),
            uint64(block.timestamp + 500), 100, keccak256("revoked-quote-salt")
        );
        vm.prank(a);
        kernel.revokeOperator(aId);
        vm.prank(customer);
        token.approve(address(kernel), 30);
        vm.prank(customer);
        vm.expectRevert();
        kernel.fundOrder(revokedQuote, keccak256("revoked-quote-order"));

        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(
            aId, operator, 50, 100, 100, uint64(block.timestamp + 1_000)
        );
        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, true);
        vm.prank(operator);
        bytes32 permissionQuote = kernel.createQuoteV2(
            aId, customer, service, keccak256("permission"), 30, 0, address(0),
            uint64(block.timestamp + 500), 100, keccak256("permission-quote-salt")
        );
        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, false);
        vm.prank(customer);
        vm.expectRevert();
        kernel.fundOrder(permissionQuote, keccak256("permission-quote-order"));

        vm.prank(a);
        kernel.setQuoteServicePermission(aId, service, true);
        vm.prank(a);
        kernel.grantOperatorWithCumulativeLimit(
            aId, operator, 50, 100, 100, uint64(block.timestamp + 20)
        );
        vm.prank(operator);
        bytes32 expiryQuote = kernel.createQuoteV2(
            aId, customer, service, keccak256("expiry"), 30, 0, address(0),
            uint64(block.timestamp + 500), 100, keccak256("expiry-quote-salt")
        );
        vm.warp(block.timestamp + 20);
        vm.prank(customer);
        vm.expectRevert();
        kernel.fundOrder(expiryQuote, keccak256("expiry-quote-order"));
        require(token.balanceOf(customer) == 1200, "unauthorized quote moved payer funds");
        require(kernel.totalEscrow() == 0, "unauthorized quote created escrow");
    }

    function testZeroAndFullValueMilestoneTransitions() public {
        bytes32 zeroOrder = _fundOrder(100, 0, address(0), keccak256("zero"));
        vm.prank(a);
        kernel.submitDelivery(zeroOrder, keccak256("zero-artifact"));
        vm.prank(a);
        vm.expectRevert();
        kernel.submitDelivery(zeroOrder, keccak256("duplicate"));
        vm.prank(customer);
        vm.expectRevert();
        kernel.acceptMilestone(zeroOrder);
        vm.prank(customer);
        kernel.acceptFinal(zeroOrder);
        require(token.balanceOf(kernel.vaultOf(aId)) == 100, "zero milestone payout");
        vm.prank(customer);
        vm.expectRevert();
        kernel.acceptFinal(zeroOrder);

        bytes32 fullOrder = _fundOrder(100, 100, kernel.vaultOf(cId), keccak256("full"));
        vm.prank(a);
        kernel.submitDelivery(fullOrder, keccak256("full-artifact"));
        vm.prank(customer);
        kernel.acceptMilestone(fullOrder);
        require(kernel.orderStatus(fullOrder) == CommerceKernel.OrderStatus.Completed, "full milestone state");
        require(token.balanceOf(kernel.vaultOf(cId)) == 100, "full milestone recipient");
        require(kernel.totalEscrow() == 0, "full milestone escrow");
    }

    function testDeliveryAcceptanceWindowAndNoLateAcceptance() public {
        uint64 deadline = uint64(block.timestamp + 1000);
        vm.prank(a);
        bytes32 quote = kernel.createQuoteV2(
            aId, customer, keccak256("svc"), keccak256("input"), 100, 0, address(0),
            deadline, 20, keccak256("window")
        );
        bytes32 order = keccak256("window-order");
        vm.startPrank(customer);
        token.approve(address(kernel), 100);
        kernel.fundOrder(quote, order);
        vm.stopPrank();
        vm.warp(deadline - 1);
        vm.prank(a);
        kernel.submitDelivery(order, keccak256("first"));
        vm.warp(deadline + 18);
        vm.prank(customer);
        kernel.acceptFinal(order);
        require(kernel.orderStatus(order) == CommerceKernel.OrderStatus.Completed, "window not from delivery");
    }

    function testExactFundingDeliveryAndAcceptanceExpiryBoundaries() public {
        uint64 deadline = uint64(block.timestamp + 20);
        vm.prank(a);
        bytes32 quote = kernel.createQuoteV2(
            aId, customer, keccak256("late"), keccak256("input"), 50, 0, address(0),
            deadline, 5, keccak256("late-quote")
        );
        bytes32 order = keccak256("late-order");
        vm.prank(customer);
        token.approve(address(kernel), 50);
        vm.warp(deadline);
        vm.prank(customer);
        vm.expectRevert();
        kernel.fundOrder(quote, order);

        uint64 deadline2 = deadline + 20;
        vm.prank(a);
        bytes32 quote2 = kernel.createQuoteV2(
            aId, customer, keccak256("late"), keccak256("input2"), 50, 0, address(0),
            deadline2, 5, keccak256("late-quote2")
        );
        bytes32 order2 = keccak256("late-order2");
        vm.startPrank(customer);
        token.approve(address(kernel), 50);
        kernel.fundOrder(quote2, order2);
        vm.stopPrank();
        vm.warp(deadline2);
        vm.prank(a);
        vm.expectRevert();
        kernel.submitDelivery(order2, keccak256("too-late"));
        vm.prank(customer);
        kernel.claimExpired(order2);
        require(kernel.orderStatus(order2) == CommerceKernel.OrderStatus.Refunded, "missed delivery not refunded");
        require(kernel.totalEscrow() == 0, "expired escrow remains");

        bytes32 acceptedOrder = _fundOrder(50, 0, address(0), keccak256("accept-expiry"));
        vm.prank(a);
        kernel.submitDelivery(acceptedOrder, keccak256("delivered"));
        vm.warp(block.timestamp + 1000);
        vm.prank(customer);
        vm.expectRevert();
        kernel.acceptFinal(acceptedOrder);
        vm.prank(customer);
        kernel.claimExpired(acceptedOrder);
        require(kernel.orderStatus(acceptedOrder) == CommerceKernel.OrderStatus.Refunded, "late acceptance not refunded");
    }

    function testPendingExpiryAndSupplierPermission() public {
        bytes32 service = keccak256("expiry-service");
        bytes32 id = keccak256("expiring");
        vm.prank(a);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            id, aId, bId, 10, uint64(block.timestamp + 10), uint64(block.timestamp + 20),
            10, uint64(block.timestamp + 30), service, keccak256("i"), false
        );
        vm.prank(a);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            id, aId, bId, 10, uint64(block.timestamp + 10), uint64(block.timestamp + 20),
            10, uint64(block.timestamp + 30), service, keccak256("duplicate"), false
        );
        vm.prank(a);
        kernel.setSupplierApproval(aId, bId, service, true);
        vm.prank(a);
        kernel.commitPurchaseV2(
            id, aId, bId, 10, uint64(block.timestamp + 10), uint64(block.timestamp + 20),
            10, uint64(block.timestamp + 30), service, keccak256("i"), false
        );
        (uint256 pending,) = kernel.businessExposure(aId);
        require(pending == 10, "pending exposure missing");
        vm.warp(block.timestamp + 10);
        kernel.expirePendingPurchase(id);
        (pending,) = kernel.businessExposure(aId);
        require(pending == 0, "expiry did not release exposure");
        require(kernel.purchaseStatus(id) == CommerceKernel.PurchaseStatus.Cancelled, "expiry state");
    }

    function testImmediateCommitmentReservesAndPaysOnce() public {
        bytes32 service = keccak256("immediate");
        vm.prank(a);
        kernel.setSupplierApproval(aId, bId, service, true);
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 100);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(100);
        vm.stopPrank();
        bytes32 purchaseId = keccak256("immediate-purchase");
        _createAcceptedDeferred(purchaseId, aId, bId, a, b, 80, service, true);
        require(kernel.purchaseStatus(purchaseId) == CommerceKernel.PurchaseStatus.DirectSettled, "immediate unsettled");
        require(token.balanceOf(kernel.vaultOf(bId)) == 80, "immediate recipient");
        require(kernel.reservedImmediate(aId) == 0, "reserve was not discharged");
    }

    function testImmediateCancellationReleasesReserve() public {
        bytes32 service = keccak256("reserved");
        vm.prank(a);
        kernel.setSupplierApproval(aId, bId, service, true);
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 100);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(100);
        kernel.commitPurchaseV2(
            keccak256("cancel-reserve"), aId, bId, 60,
            uint64(block.timestamp + 100), uint64(block.timestamp + 200), 100,
            uint64(block.timestamp + 300), service, keccak256("i"), true
        );
        vm.stopPrank();
        require(kernel.freeCash(aId) == 40, "commitment not reserved");
        address vault = kernel.vaultOf(aId);
        vm.prank(a);
        vm.expectRevert();
        EnterpriseVault(vault).withdrawFree(a, 41);
        vm.prank(b);
        kernel.cancelPendingPurchase(keccak256("cancel-reserve"));
        require(kernel.freeCash(aId) == 100, "reservation not released");
        require(kernel.reservedImmediate(aId) == 0, "reserve counter not released");
    }

    function testMutualResolutionRequiresBothPartiesAndReleasesExposure() public {
        bytes32 service = keccak256("resolve");
        bytes32 id = keccak256("resolvable");
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 20);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(20);
        vm.stopPrank();
        _createAcceptedDeferred(id, aId, bId, a, b, 20, service, false);
        vm.prank(a);
        kernel.proposeMutualResolution(id, 7);
        vm.prank(a);
        kernel.approveMutualResolution(id, 7);
        require(kernel.purchaseStatus(id) == CommerceKernel.PurchaseStatus.Accepted, "single party resolved");
        require(token.balanceOf(kernel.vaultOf(bId)) == 0, "single party payment");
        vm.prank(b);
        kernel.approveMutualResolution(id, 7);
        require(kernel.purchaseStatus(id) == CommerceKernel.PurchaseStatus.Resolved, "resolution not final");
        require(token.balanceOf(kernel.vaultOf(bId)) == 7, "resolution payment");
        (, uint256 open) = kernel.businessExposure(aId);
        require(open == 0, "resolved exposure remains");
    }

    function testAcceptedDebtRemainsPayableAfterDueDate() public {
        bytes32 service = keccak256("overdue-payment");
        bytes32 debt = keccak256("overdue-debt");
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 20);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(20);
        vm.stopPrank();
        _createAcceptedDeferred(debt, aId, bId, a, b, 20, service, false);
        vm.warp(block.timestamp + 1_000);
        vm.prank(a);
        kernel.settleDirect(debt);
        require(kernel.purchaseStatus(debt) == CommerceKernel.PurchaseStatus.DirectSettled, "overdue debt not paid");
        require(token.balanceOf(kernel.vaultOf(bId)) == 20, "overdue payment missing");
    }

    function testInactiveSupplierCannotTakeNewWorkButExistingDebtRemainsPayable() public {
        bytes32 service = keccak256("active-check");
        bytes32 debt = keccak256("existing-debt");
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 20);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(20);
        vm.stopPrank();
        address creditorVault = kernel.vaultOf(bId);
        _createAcceptedDeferred(debt, aId, bId, a, b, 20, service, false);
        kernel.setBusinessActive(bId, false);
        vm.prank(a);
        vm.expectRevert();
        kernel.commitPurchaseV2(
            keccak256("new-debt"), aId, bId, 1, uint64(block.timestamp + 100),
            uint64(block.timestamp + 200), 100, uint64(block.timestamp + 500),
            service, keccak256("new-input"), false
        );
        vm.prank(a);
        kernel.settleDirect(debt);
        require(token.balanceOf(creditorVault) == 20, "existing payable blocked");
    }

    function testBatchConsentRevocationFailureAndReplay() public {
        bytes32[] memory ids = _prepareClearing();
        bytes32[] memory duplicates = new bytes32[](2);
        duplicates[0] = ids[0];
        duplicates[1] = ids[0];
        vm.expectRevert();
        kernel.executeBatch(duplicates, uint64(block.timestamp + 1000), keccak256("execute-duplicates"));
        vm.prank(a);
        vm.expectRevert();
        kernel.approveBatch(duplicates, uint64(block.timestamp + 1000), keccak256("duplicates"));
        uint64 expiry = uint64(block.timestamp + 1000);
        bytes32 salt = keccak256("faults");
        vm.prank(a);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.approveBatch(ids, expiry, salt);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        vm.prank(c);
        kernel.approveBatch(ids, expiry, salt);
        bytes32 batchHash = kernel.hashBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.revokeBatch(batchHash);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.approveBatch(ids, expiry, salt);
        uint256 aBefore = token.balanceOf(kernel.vaultOf(aId));
        uint256 bBefore = token.balanceOf(kernel.vaultOf(bId));
        token.blockRecipient(kernel.vaultOf(cId));
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        require(token.balanceOf(kernel.vaultOf(aId)) == aBefore, "partial debit after failed batch");
        require(token.balanceOf(kernel.vaultOf(bId)) == bBefore, "partial credit after failed batch");
        token.blockRecipient(address(0));
        kernel.executeBatch(ids, expiry, salt);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
    }

    function testNetZeroParticipantsStillApprove() public {
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = bytes32(uint256(1));
        ids[1] = bytes32(uint256(2));
        ids[2] = bytes32(uint256(3));
        _createAcceptedDeferred(ids[0], aId, bId, a, b, 20, keccak256("s1"), false);
        _createAcceptedDeferred(ids[1], bId, cId, b, c, 20, keccak256("s2"), false);
        _createAcceptedDeferred(ids[2], cId, aId, c, a, 20, keccak256("s3"), false);
        uint64 expiry = uint64(block.timestamp + 1000);
        bytes32 salt = keccak256("netzero");
        vm.prank(a);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.approveBatch(ids, expiry, salt);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        vm.prank(c);
        kernel.approveBatch(ids, expiry, salt);
        kernel.executeBatch(ids, expiry, salt);
        require(token.balanceOf(kernel.vaultOf(aId)) == 0, "net zero moved cash");
        require(token.balanceOf(kernel.vaultOf(bId)) == 0, "net zero moved cash");
        require(token.balanceOf(kernel.vaultOf(cId)) == 0, "net zero moved cash");
    }

    function testOverlappingBatchCannotDischargeTwice() public {
        bytes32[] memory ids = _prepareClearing();
        uint64 expiry = uint64(block.timestamp + 1000);
        bytes32 saltOne = keccak256("overlap-one");
        bytes32 saltTwo = keccak256("overlap-two");
        vm.prank(a); kernel.approveBatch(ids, expiry, saltOne);
        vm.prank(b); kernel.approveBatch(ids, expiry, saltOne);
        vm.prank(c); kernel.approveBatch(ids, expiry, saltOne);
        vm.prank(a); kernel.approveBatch(ids, expiry, saltTwo);
        vm.prank(b); kernel.approveBatch(ids, expiry, saltTwo);
        vm.prank(c); kernel.approveBatch(ids, expiry, saltTwo);
        kernel.executeBatch(ids, expiry, saltOne);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, saltTwo);
    }

    function testFuzzNettingCashConservation(uint96 seedX, uint96 seedY, uint96 seedZ) public {
        uint256 x = 200 + uint256(seedX % 50);
        uint256 y = 120 + uint256(seedY % 40);
        uint256 z = 50 + uint256(seedZ % 40);
        uint256 residual = x - z;
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = bytes32(uint256(1));
        ids[1] = bytes32(uint256(2));
        ids[2] = bytes32(uint256(3));
        _createAcceptedDeferred(ids[0], aId, bId, a, b, x, keccak256("fx"), false);
        _createAcceptedDeferred(ids[1], bId, cId, b, c, y, keccak256("fy"), false);
        _createAcceptedDeferred(ids[2], cId, aId, c, a, z, keccak256("fz"), false);
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), residual);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(residual);
        vm.stopPrank();
        uint256 totalBefore = _trackedTokenTotal();
        uint64 expiry = uint64(block.timestamp + 1000);
        bytes32 salt = keccak256(abi.encode(seedX, seedY, seedZ));
        vm.prank(a); kernel.approveBatch(ids, expiry, salt);
        vm.prank(b); kernel.approveBatch(ids, expiry, salt);
        vm.prank(c); kernel.approveBatch(ids, expiry, salt);
        kernel.executeBatch(ids, expiry, salt);
        require(token.balanceOf(kernel.vaultOf(aId)) == 0, "debtor residual");
        require(token.balanceOf(kernel.vaultOf(bId)) == x - y, "net creditor B");
        require(token.balanceOf(kernel.vaultOf(cId)) == y - z, "net creditor C");
        require(_trackedTokenTotal() == totalBefore, "token conservation");
    }

    function testFuzzRandomizedFivePartyObligationGraph(
        uint64 seed0,
        uint64 seed1,
        uint64 seed2,
        uint64 seed3,
        uint64 seed4,
        uint64 seed5
    ) public {
        vm.prank(d);
        (uint256 dId,) = kernel.registerBusinessForSelf(keccak256("random graph d"));
        vm.prank(e);
        (uint256 eId,) = kernel.registerBusinessForSelf(keccak256("random graph e"));
        vm.prank(d);
        kernel.setPolicy(dId, 1_000, 0);
        vm.prank(e);
        kernel.setPolicy(eId, 1_000, 0);

        uint256[6] memory amounts = [
            uint256(1 + seed0 % 25),
            uint256(1 + seed1 % 25),
            uint256(1 + seed2 % 25),
            uint256(1 + seed3 % 25),
            uint256(1 + seed4 % 25),
            uint256(1 + seed5 % 25)
        ];
        uint256[5] memory businessIds = [aId, bId, cId, dId, eId];
        address[5] memory owners = [a, b, c, d, e];
        int256[5] memory nets;
        bool[5] memory participants;
        uint256[6] memory debtors;
        uint256[6] memory creditors;
        address[6] memory debtorOwners;
        address[6] memory creditorOwners;
        bytes32[] memory ids = new bytes32[](amounts.length);
        for (uint256 i; i < amounts.length; i++) {
            uint256 debtorIndex = uint256(keccak256(abi.encode(seed0, seed2, i))) % 5;
            uint256 creditorIndex = uint256(keccak256(abi.encode(seed1, seed3, i))) % 4;
            if (creditorIndex >= debtorIndex) creditorIndex++;
            debtors[i] = businessIds[debtorIndex];
            creditors[i] = businessIds[creditorIndex];
            debtorOwners[i] = owners[debtorIndex];
            creditorOwners[i] = owners[creditorIndex];
            participants[debtorIndex] = true;
            participants[creditorIndex] = true;
            nets[debtorIndex] -= int256(amounts[i]);
            nets[creditorIndex] += int256(amounts[i]);
            ids[i] = bytes32(i + 1);
            _createAcceptedDeferred(
                ids[i], debtors[i], creditors[i], debtorOwners[i], creditorOwners[i],
                amounts[i], keccak256(abi.encode("random-service", i)), false
            );
        }
        int256 netTotal;
        for (uint256 i; i < nets.length; i++) netTotal += nets[i];
        require(netTotal == 0, "graph nets do not conserve value");

        for (uint256 i; i < nets.length; i++) {
            if (nets[i] < 0) {
                uint256 amount = uint256(-nets[i]);
                address vault = kernel.vaultOf(businessIds[i]);
                token.mint(owners[i], amount);
                vm.startPrank(owners[i]);
                token.approve(vault, amount);
                EnterpriseVault(vault).deposit(amount);
                vm.stopPrank();
            }
        }

        uint256 totalBefore = token.balanceOf(a) + token.balanceOf(b) + token.balanceOf(c)
            + token.balanceOf(d) + token.balanceOf(e) + token.balanceOf(customer)
            + token.balanceOf(kernel.vaultOf(aId)) + token.balanceOf(kernel.vaultOf(bId))
            + token.balanceOf(kernel.vaultOf(cId)) + token.balanceOf(kernel.vaultOf(dId))
            + token.balanceOf(kernel.vaultOf(eId)) + token.balanceOf(address(kernel));
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256(abi.encode(amounts, seed0, seed1, seed2, seed3, seed4, seed5));
        for (uint256 i; i < owners.length; i++) {
            if (participants[i]) {
                vm.prank(owners[i]);
                kernel.approveBatch(ids, expiry, salt);
            }
        }
        kernel.executeBatch(ids, expiry, salt);

        for (uint256 i; i < nets.length; i++) {
            uint256 expected = nets[i] > 0 ? uint256(nets[i]) : 0;
            require(token.balanceOf(kernel.vaultOf(businessIds[i])) == expected, "wrong net balance");
        }
        uint256 totalAfter = token.balanceOf(a) + token.balanceOf(b) + token.balanceOf(c)
            + token.balanceOf(d) + token.balanceOf(e) + token.balanceOf(customer)
            + token.balanceOf(kernel.vaultOf(aId)) + token.balanceOf(kernel.vaultOf(bId))
            + token.balanceOf(kernel.vaultOf(cId)) + token.balanceOf(kernel.vaultOf(dId))
            + token.balanceOf(kernel.vaultOf(eId)) + token.balanceOf(address(kernel));
        require(totalAfter == totalBefore, "random graph token conservation");
    }

    function _fundOrder(uint256 price, uint256 milestone, address recipient, bytes32 salt)
        private returns (bytes32 orderId)
    {
        uint64 deadline = uint64(block.timestamp + 1000);
        vm.prank(a);
        bytes32 quote = kernel.createQuoteV2(
            aId, customer, keccak256("service"), keccak256("input"), price,
            milestone, recipient, deadline, 1000, salt
        );
        orderId = keccak256(abi.encode(salt, "order"));
        vm.startPrank(customer);
        token.approve(address(kernel), price);
        kernel.fundOrder(quote, orderId);
        vm.stopPrank();
    }

    function _prepareClearing() private returns (bytes32[] memory ids) {
        ids = new bytes32[](3);
        ids[0] = keccak256("one");
        ids[1] = keccak256("two");
        ids[2] = keccak256("three");
        for (uint256 i; i < ids.length; i++) {
            for (uint256 j = i + 1; j < ids.length; j++) {
                if (uint256(ids[j]) < uint256(ids[i])) (ids[i], ids[j]) = (ids[j], ids[i]);
            }
        }
        _createAcceptedDeferred(ids[0], aId, bId, a, b, 45, keccak256("normalize"), false);
        _createAcceptedDeferred(ids[1], bId, cId, b, c, 25, keccak256("assure"), false);
        _createAcceptedDeferred(ids[2], cId, aId, c, a, 15, keccak256("benchmark"), false);
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 30);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(30);
        vm.stopPrank();
    }

    function _createAcceptedDeferred(
        bytes32 id,
        uint256 debtorId,
        uint256 creditorId,
        address debtorOwner,
        address creditorOwner,
        uint256 amount,
        bytes32 service,
        bool immediate
    ) private {
        vm.prank(debtorOwner);
        kernel.setSupplierApproval(debtorId, creditorId, service, true);
        uint64 acceptBy = uint64(block.timestamp + 100);
        uint64 deliveryDeadline = uint64(block.timestamp + 200);
        uint64 dueDate = uint64(block.timestamp + 500);
        vm.prank(debtorOwner);
        kernel.commitPurchaseV2(
            id, debtorId, creditorId, amount, acceptBy, deliveryDeadline, 100, dueDate,
            service, keccak256(abi.encode(id, "input")), immediate
        );
        vm.prank(creditorOwner);
        kernel.acceptPurchase(id);
        vm.prank(creditorOwner);
        kernel.deliverPurchase(id, keccak256(abi.encode(id, "deliverable")));
        vm.prank(debtorOwner);
        kernel.acceptDeliveredPurchase(id);
    }

    function _trackedTokenTotal() private view returns (uint256) {
        return token.balanceOf(a) + token.balanceOf(b) + token.balanceOf(c)
            + token.balanceOf(customer) + token.balanceOf(address(kernel))
            + token.balanceOf(kernel.vaultOf(aId)) + token.balanceOf(kernel.vaultOf(bId))
            + token.balanceOf(kernel.vaultOf(cId));
    }
}

