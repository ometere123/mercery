import type { Metadata } from "next";
import { WorkspaceApp } from "../../workspace-app";

export const metadata: Metadata = { title: "Treasury — Mercery", description: "Manage Aevum treasury balances, reservations, obligations, and financial reporting." };

export default function TreasuryPage() { return <WorkspaceApp initialWorkspace="Treasury" />; }
