// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel } from "../contracts/CommerceKernel.sol";

interface VmConfigureV4 {
    function envAddress(string calldata name) external returns (address);
    function envUint(string calldata name) external returns (uint256);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

/// @notice Applies owner-approved policies to the corrected V4 kernel after treasury migration.
contract ConfigureReleaseV4 {
    VmConfigureV4 internal constant vm =
        VmConfigureV4(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external {
        CommerceKernel kernel = CommerceKernel(vm.envAddress("KERNEL_ADDRESS"));
        address ownerA = vm.envAddress("BUSINESS_A_OWNER");
        address ownerB = vm.envAddress("BUSINESS_B_OWNER");
        address ownerC = vm.envAddress("BUSINESS_C_OWNER");
        address operatorA = vm.envAddress("OPERATOR_A");
        address operatorB = vm.envAddress("OPERATOR_B");
        address operatorC = vm.envAddress("OPERATOR_C");
        uint64 expiry = uint64(block.timestamp + 90 days);

        bytes32 analytics = keccak256("operating-report");
        bytes32 normalization = keccak256("normalize-csv");
        bytes32 assurance = keccak256("assurance-check");

        vm.startBroadcast(vm.envUint("BUSINESS_A_PRIVATE_KEY"));
        kernel.setPolicy(1, 200_000, 0);
        kernel.grantOperatorWithCumulativeLimit(1, operatorA, 200_000, 200_000, 300_000, expiry);
        kernel.setQuoteServicePermission(1, analytics, true);
        kernel.setQuoteRecipientPermission(1, kernel.vaultOf(3), true);
        kernel.setSupplierApproval(1, 2, normalization, true);
        vm.stopBroadcast();

        vm.startBroadcast(vm.envUint("BUSINESS_B_PRIVATE_KEY"));
        kernel.setPolicy(2, 200_000, 0);
        kernel.grantOperatorWithCumulativeLimit(2, operatorB, 200_000, 200_000, 300_000, expiry);
        kernel.setQuoteServicePermission(2, normalization, true);
        kernel.setSupplierApproval(2, 3, assurance, true);
        vm.stopBroadcast();

        vm.startBroadcast(vm.envUint("BUSINESS_C_PRIVATE_KEY"));
        kernel.setPolicy(3, 200_000, 0);
        kernel.grantOperatorWithCumulativeLimit(3, operatorC, 200_000, 200_000, 300_000, expiry);
        kernel.setQuoteServicePermission(3, assurance, true);
        kernel.setSupplierApproval(3, 1, analytics, true);
        vm.stopBroadcast();

        require(kernel.businessOfOwner(ownerA) == 1, "business A owner mismatch");
        require(kernel.businessOfOwner(ownerB) == 2, "business B owner mismatch");
        require(kernel.businessOfOwner(ownerC) == 3, "business C owner mismatch");
        require(kernel.quoteServicePermission(1, analytics), "analytics permission missing");
        require(kernel.quoteServicePermission(2, normalization), "normalization permission missing");
        require(kernel.quoteServicePermission(3, assurance), "assurance permission missing");
        require(kernel.quoteRecipientPermission(1, kernel.vaultOf(3)), "milestone recipient permission missing");
        require(kernel.approvedSuppliers(1, 2, normalization), "A->B supplier permission missing");
        require(kernel.approvedSuppliers(2, 3, assurance), "B->C supplier permission missing");
        require(kernel.approvedSuppliers(3, 1, analytics), "C->A supplier permission missing");
        require(kernel.freeCash(1) == 100_000, "business A migrated cash mismatch");
        require(kernel.freeCash(2) == 20_000, "business B migrated cash mismatch");
        require(kernel.freeCash(3) == 30_000, "business C migrated cash mismatch");
    }
}
