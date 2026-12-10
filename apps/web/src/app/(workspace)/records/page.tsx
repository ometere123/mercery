import type { Metadata } from "next";
import { WorkspaceApp } from "../../workspace-app";

export const metadata: Metadata = { title: "Records — MERCERY", description: "Inspect signed financial records, canonical receipts, deliverables, and reconciliation evidence." };

export default function RecordsPage() { return <WorkspaceApp initialWorkspace="Records" />; }
