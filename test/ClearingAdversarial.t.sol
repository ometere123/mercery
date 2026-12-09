// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, EnterpriseVault, IERC20 } from "../contracts/CommerceKernel.sol";

interface VmClearingAdversarial {
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert() external;
}

/// @dev Minimal token whose late recipient failure can exercise transaction-wide rollback.
contract ClearingAdversarialToken is IERC20 {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;
    address public blockedRecipient;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function blockRecipient(address recipient) external {
        blockedRecipient = recipient;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(
            to != blockedRecipient && balanceOf[msg.sender] >= amount, "token transfer rejected"
        );
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(
            to != blockedRecipient && balanceOf[from] >= amount
                && allowance[from][msg.sender] >= amount,
            "token transferFrom rejected"
        );
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Independent regressions for the clearing consent and cash conservation boundary.
contract ClearingAdversarialTest {
    VmClearingAdversarial private constant vm =
        VmClearingAdversarial(address(uint160(uint256(keccak256("hevm cheat code")))));

    ClearingAdversarialToken private token;
    CommerceKernel private kernel;

    address private constant A = address(0xA1);
    address private constant B = address(0xB1);
    address private constant C = address(0xC1);
    address private constant D = address(0xD1);
    address private constant E = address(0xE1);

    uint256 private aId;
    uint256 private bId;
    uint256 private cId;

    function setUp() public {
        token = new ClearingAdversarialToken();
        kernel = new CommerceKernel(IERC20(address(token)));
        (aId,) = kernel.registerBusiness(A, keccak256("adversarial A"));
        (bId,) = kernel.registerBusiness(B, keccak256("adversarial B"));
        (cId,) = kernel.registerBusiness(C, keccak256("adversarial C"));
        vm.prank(A);
        kernel.setPolicy(aId, 1_000_000, 0);
        vm.prank(B);
        kernel.setPolicy(bId, 1_000_000, 0);
        vm.prank(C);
        kernel.setPolicy(cId, 1_000_000, 0);
    }

    function testClearingRejectsMissingParticipantApproval() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("missing participant approval");
        _approve(ids, expiry, salt, A, B);

        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);

        _assertAccepted(ids);
        _assertOpenExposure(aId, 45);
        _assertOpenExposure(bId, 25);
        _assertOpenExposure(cId, 15);
        _assertVaultBalances(0, 0, 0);
    }

    function testClearingRejectsRevokedConsent() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("revoked consent");
        _approve(ids, expiry, salt, A, B, C);
        bytes32 batchHash = kernel.hashBatch(ids, expiry, salt);
        vm.prank(B);
        kernel.revokeBatch(batchHash);

        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);

        _assertAccepted(ids);
        _assertVaultBalances(0, 0, 0);
    }

    function testClearingRejectsDuplicateObligationIds() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        bytes32[] memory duplicateIds = new bytes32[](2);
        duplicateIds[0] = ids[0];
        duplicateIds[1] = ids[0];
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("duplicate obligations");

        vm.prank(A);
        vm.expectRevert();
        kernel.approveBatch(duplicateIds, expiry, salt);
        vm.expectRevert();
        kernel.executeBatch(duplicateIds, expiry, salt);
        _assertAccepted(ids);
    }

    function testOverlappingBatchCannotSettleObligationTwice() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        _fundVault(A, aId, 30);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 firstSalt = keccak256("overlap batch first");
        bytes32 secondSalt = keccak256("overlap batch second");
        _approve(ids, expiry, firstSalt, A, B, C);
        _approve(ids, expiry, secondSalt, A, B, C);

        kernel.executeBatch(ids, expiry, firstSalt);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, secondSalt);

        _assertCleared(ids);
        _assertVaultBalances(0, 20, 10);
    }

    function testExecutedBatchCannotBeReplayed() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        _fundVault(A, aId, 30);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("replay batch");
        _approve(ids, expiry, salt, A, B, C);

        kernel.executeBatch(ids, expiry, salt);
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);

        _assertCleared(ids);
        _assertVaultBalances(0, 20, 10);
    }

    function testInsufficientNetDebtorFundsLeaveBatchUntouched() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("insufficient cash");
        _approve(ids, expiry, salt, A, B, C);

        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);

        _assertAccepted(ids);
        _assertVaultBalances(0, 0, 0);
        _assertOpenExposure(aId, 45);
        _assertOpenExposure(bId, 25);
        _assertOpenExposure(cId, 15);
    }

    function testLateTokenTransferFailureRollsBackEarlierBatchTransfer() public {
        bytes32[] memory ids = _threeWayGraph(45, 25, 15);
        _fundVault(A, aId, 30);
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("late transfer failure");
        _approve(ids, expiry, salt, A, B, C);

        // Netting sends 20 to B and then 10 to C; reject the latter transfer after the former.
        token.blockRecipient(kernel.vaultOf(cId));
        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);

        _assertAccepted(ids);
        _assertVaultBalances(30, 0, 0);
        _assertOpenExposure(aId, 45);
        _assertOpenExposure(bId, 25);
        _assertOpenExposure(cId, 15);

        token.blockRecipient(address(0));
        kernel.executeBatch(ids, expiry, salt);
        _assertCleared(ids);
        _assertVaultBalances(0, 20, 10);
    }

    function testNetZeroBusinessesStillNeedApprovalAndClearWithoutTransfers() public {
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = bytes32(uint256(1));
        ids[1] = bytes32(uint256(2));
        ids[2] = bytes32(uint256(3));
        _createAccepted(ids[0], aId, bId, A, B, 20, keccak256("zero net AB"));
        _createAccepted(ids[1], bId, cId, B, C, 20, keccak256("zero net BC"));
        _createAccepted(ids[2], cId, aId, C, A, 20, keccak256("zero net CA"));
        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256("net zero businesses");
        _approve(ids, expiry, salt, A, B);

        vm.expectRevert();
        kernel.executeBatch(ids, expiry, salt);
        _assertAccepted(ids);

        vm.prank(C);
        kernel.approveBatch(ids, expiry, salt);
        kernel.executeBatch(ids, expiry, salt);
        _assertCleared(ids);
        _assertVaultBalances(0, 0, 0);
    }

    function testFuzzRandomizedObligationGraphConservesCash(
        uint64 seed0,
        uint64 seed1,
        uint64 seed2,
        uint64 seed3,
        uint64 seed4,
        uint64 seed5
    )
        public
    {
        uint256 dId;
        uint256 eId;
        vm.prank(D);
        (dId,) = kernel.registerBusinessForSelf(keccak256("random D"));
        vm.prank(E);
        (eId,) = kernel.registerBusinessForSelf(keccak256("random E"));
        vm.prank(D);
        kernel.setPolicy(dId, 1_000_000, 0);
        vm.prank(E);
        kernel.setPolicy(eId, 1_000_000, 0);

        uint256[5] memory businessIds = [aId, bId, cId, dId, eId];
        address[5] memory owners = [A, B, C, D, E];
        int256[5] memory net;
        bool[5] memory participates;
        bytes32[] memory ids = new bytes32[](6);

        for (uint256 i; i < ids.length; ++i) {
            uint256 debtor = uint256(keccak256(abi.encode(seed0, seed2, i))) % 5;
            uint256 creditor = uint256(keccak256(abi.encode(seed1, seed3, i))) % 4;
            if (creditor >= debtor) ++creditor;
            uint256 amount = 1 + uint256(keccak256(abi.encode(seed4, seed5, i))) % 25;
            ids[i] = bytes32(i + 1);
            participates[debtor] = true;
            participates[creditor] = true;
            net[debtor] -= int256(amount);
            net[creditor] += int256(amount);
            _createAccepted(
                ids[i],
                businessIds[debtor],
                businessIds[creditor],
                owners[debtor],
                owners[creditor],
                amount,
                keccak256(abi.encode("random service", i))
            );
        }

        int256 netSum;
        for (uint256 i; i < net.length; ++i) {
            netSum += net[i];
            if (net[i] < 0) {
                uint256 amount = uint256(-net[i]);
                _fundVault(owners[i], businessIds[i], amount);
            }
        }
        require(netSum == 0, "obligation graph does not conserve value");
        uint256 totalBefore = _trackedFive(businessIds, owners);

        uint64 expiry = uint64(block.timestamp + 1_000);
        bytes32 salt = keccak256(abi.encode(seed0, seed1, seed2, seed3, seed4, seed5));
        for (uint256 i; i < owners.length; ++i) {
            if (participates[i]) {
                vm.prank(owners[i]);
                kernel.approveBatch(ids, expiry, salt);
            }
        }
        kernel.executeBatch(ids, expiry, salt);

        for (uint256 i; i < net.length; ++i) {
            uint256 expectedBalance = net[i] > 0 ? uint256(net[i]) : 0;
            require(
                token.balanceOf(kernel.vaultOf(businessIds[i])) == expectedBalance,
                "incorrect randomized net balance"
            );
        }
        require(_trackedFive(businessIds, owners) == totalBefore, "random graph cash not conserved");
        _assertCleared(ids);
    }

    function _threeWayGraph(
        uint256 ab,
        uint256 bc,
        uint256 ca
    )
        private
        returns (bytes32[] memory ids)
    {
        ids = new bytes32[](3);
        ids[0] = bytes32(uint256(1));
        ids[1] = bytes32(uint256(2));
        ids[2] = bytes32(uint256(3));
        _createAccepted(ids[0], aId, bId, A, B, ab, keccak256("service AB"));
        _createAccepted(ids[1], bId, cId, B, C, bc, keccak256("service BC"));
        _createAccepted(ids[2], cId, aId, C, A, ca, keccak256("service CA"));
    }

    function _createAccepted(
        bytes32 id,
        uint256 debtorId,
        uint256 creditorId,
        address debtorOwner,
        address creditorOwner,
        uint256 amount,
        bytes32 service
    )
        private
    {
        vm.prank(debtorOwner);
        kernel.setSupplierApproval(debtorId, creditorId, service, true);
        uint64 acceptBy = uint64(block.timestamp + 100);
        uint64 deliveryDeadline = uint64(block.timestamp + 200);
        uint64 dueDate = uint64(block.timestamp + 500);
        vm.prank(debtorOwner);
        kernel.commitPurchaseV2(
            id,
            debtorId,
            creditorId,
            amount,
            acceptBy,
            deliveryDeadline,
            100,
            dueDate,
            service,
            keccak256(abi.encode(id, "input")),
            false
        );
        vm.prank(creditorOwner);
        kernel.acceptPurchase(id);
        vm.prank(creditorOwner);
        kernel.deliverPurchase(id, keccak256(abi.encode(id, "deliverable")));
        vm.prank(debtorOwner);
        kernel.acceptDeliveredPurchase(id);
    }

    function _approve(
        bytes32[] memory ids,
        uint64 expiry,
        bytes32 salt,
        address first,
        address second
    )
        private
    {
        vm.prank(first);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(second);
        kernel.approveBatch(ids, expiry, salt);
    }

    function _approve(
        bytes32[] memory ids,
        uint64 expiry,
        bytes32 salt,
        address first,
        address second,
        address third
    )
        private
    {
        _approve(ids, expiry, salt, first, second);
        vm.prank(third);
        kernel.approveBatch(ids, expiry, salt);
    }

    function _fundVault(address owner, uint256 businessId, uint256 amount) private {
        address vault = kernel.vaultOf(businessId);
        token.mint(owner, amount);
        vm.startPrank(owner);
        token.approve(vault, amount);
        EnterpriseVault(vault).deposit(amount);
        vm.stopPrank();
    }

    function _assertAccepted(bytes32[] memory ids) private view {
        for (uint256 i; i < ids.length; ++i) {
            require(
                kernel.purchaseStatus(ids[i]) == CommerceKernel.PurchaseStatus.Accepted,
                "failed batch changed obligation status"
            );
        }
    }

    function _assertCleared(bytes32[] memory ids) private view {
        for (uint256 i; i < ids.length; ++i) {
            require(
                kernel.purchaseStatus(ids[i]) == CommerceKernel.PurchaseStatus.Cleared,
                "successful batch did not clear obligation"
            );
        }
    }

    function _assertOpenExposure(uint256 businessId, uint256 expected) private view {
        (, uint256 open) = kernel.businessExposure(businessId);
        require(open == expected, "obligation exposure changed unexpectedly");
    }

    function _assertVaultBalances(
        uint256 expectedA,
        uint256 expectedB,
        uint256 expectedC
    )
        private
        view
    {
        require(token.balanceOf(kernel.vaultOf(aId)) == expectedA, "unexpected A vault balance");
        require(token.balanceOf(kernel.vaultOf(bId)) == expectedB, "unexpected B vault balance");
        require(token.balanceOf(kernel.vaultOf(cId)) == expectedC, "unexpected C vault balance");
    }

    function _trackedFive(
        uint256[5] memory businessIds,
        address[5] memory owners
    )
        private
        view
        returns (uint256 total)
    {
        for (uint256 i; i < businessIds.length; ++i) {
            total += token.balanceOf(owners[i]);
            total += token.balanceOf(kernel.vaultOf(businessIds[i]));
        }
        total += token.balanceOf(address(kernel));
    }
}
