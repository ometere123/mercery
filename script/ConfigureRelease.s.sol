// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, EnterpriseVault, IERC20 } from "../contracts/CommerceKernel.sol";

interface VmConfigure {
    function envAddress(string calldata name) external returns (address);
    function envUint(string calldata name) external returns (uint256);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

interface IERC20Configure {
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @notice Reproducible launch configuration for the already deployed release.
/// Keys are read only from the protected build environment and are never written to the manifest.
contract ConfigureRelease {
    VmConfigure internal constant vm = VmConfigure(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external {
        CommerceKernel kernel = CommerceKernel(vm.envAddress("KERNEL_ADDRESS"));
        IERC20 token = IERC20(vm.envAddress("TOKEN_ADDRESS"));
        address ownerA = vm.envAddress("BUSINESS_A_OWNER");
        address ownerB = vm.envAddress("BUSINESS_B_OWNER");
        address ownerC = vm.envAddress("BUSINESS_C_OWNER");
        address operatorA = vm.envAddress("OPERATOR_A");
        address operatorB = vm.envAddress("OPERATOR_B");
        address operatorC = vm.envAddress("OPERATOR_C");
        bytes32 analytics = keccak256("operating-report");
        bytes32 normalization = keccak256("normalize-csv");
        bytes32 assurance = keccak256("assurance-check");
        uint64 expiry = uint64(block.timestamp + 3 days);

        vm.startBroadcast(vm.envUint("BUSINESS_A_PRIVATE_KEY"));
        kernel.setPolicy(1, 200_000, 0);
        kernel.grantOperatorWithCumulativeLimit(1, operatorA, 200_000, 200_000, 300_000, expiry);
        if (!kernel.quoteServicePermission(1, analytics)) kernel.setQuoteServicePermission(1, analytics, true);
        address assuranceVault = kernel.vaultOf(3);
        if (!kernel.quoteRecipientPermission(1, assuranceVault)) kernel.setQuoteRecipientPermission(1, assuranceVault, true);
        if (!kernel.approvedSuppliers(1, 2, normalization)) kernel.setSupplierApproval(1, 2, normalization, true);
        vm.stopBroadcast();

        vm.startBroadcast(vm.envUint("BUSINESS_B_PRIVATE_KEY"));
        kernel.setPolicy(2, 200_000, 0);
        kernel.grantOperatorWithCumulativeLimit(2, operatorB, 200_000, 200_000, 300_000, expiry);
        if (!kernel.quoteServicePermission(2, normalization)) kernel.setQuoteServicePermission(2, normalization, true);
        if (!kernel.approvedSuppliers(2, 3, assurance)) kernel.setSupplierApproval(2, 3, assurance, true);
        vm.stopBroadcast();

        vm.startBroadcast(vm.envUint("BUSINESS_C_PRIVATE_KEY"));
        kernel.setPolicy(3, 200_000, 0);
        kernel.grantOperatorWithCumulativeLimit(3, operatorC, 200_000, 200_000, 300_000, expiry);
        if (!kernel.quoteServicePermission(3, assurance)) kernel.setQuoteServicePermission(3, assurance, true);
        if (!kernel.approvedSuppliers(3, 1, analytics)) kernel.setSupplierApproval(3, 1, analytics, true);
        vm.stopBroadcast();

        address customer = vm.envAddress("CUSTOMER_ADDRESS");
        address vaultA = kernel.vaultOf(1);
        if (token.balanceOf(customer) == 0) {
            vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
            require(token.transfer(customer, 120_000), "customer transfer failed");
            vm.stopBroadcast();
        }
        if (token.balanceOf(vaultA) == 0) {
            vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
            require(token.transfer(ownerA, 30_000), "treasury seed transfer failed");
            vm.stopBroadcast();
            vm.startBroadcast(vm.envUint("BUSINESS_A_PRIVATE_KEY"));
            require(IERC20Configure(address(token)).approve(vaultA, 30_000), "treasury seed approval failed");
            EnterpriseVault(vaultA).deposit(30_000);
            vm.stopBroadcast();
        }

        // Verify the launch policy, exact supplier graph, treasury seed and permissions.
        require(kernel.businessOfOwner(ownerA) == 1, "business A owner mismatch");
        require(kernel.businessOfOwner(ownerB) == 2, "business B owner mismatch");
        require(kernel.businessOfOwner(ownerC) == 3, "business C owner mismatch");
        require(kernel.freeCash(1) == 30_000, "business A treasury seed mismatch");
        require(kernel.freeCash(2) == 0 && kernel.freeCash(3) == 0, "business B/C must begin empty");
        require(token.balanceOf(customer) >= 120_000, "customer launch balance mismatch");
        require(kernel.quoteServicePermission(1, analytics), "analytics permission missing");
        require(kernel.quoteServicePermission(2, normalization), "normalization permission missing");
        require(kernel.quoteServicePermission(3, assurance), "assurance permission missing");
        require(kernel.quoteRecipientPermission(1, kernel.vaultOf(3)), "milestone recipient permission missing");
        require(kernel.approvedSuppliers(1, 2, normalization), "A->B supplier permission missing");
        require(kernel.approvedSuppliers(2, 3, assurance), "B->C supplier permission missing");
        require(kernel.approvedSuppliers(3, 1, analytics), "C->A supplier permission missing");
    }
}
