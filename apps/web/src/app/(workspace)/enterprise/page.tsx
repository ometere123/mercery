import type { Metadata } from "next";
import { WorkspaceApp } from "../../workspace-app";

export const metadata: Metadata = { title: "Enterprise — MERCERY", description: "Manage enterprise identity, services, operators, policies, and signed approvals." };

export default function EnterprisePage() { return <WorkspaceApp initialWorkspace="Enterprise" />; }
