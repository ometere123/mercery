export async function fetchFinancialExport(apiUrl: string, businessId: number, token: string, signal?: AbortSignal, request = fetch) {
  if (!Number.isSafeInteger(businessId) || businessId < 1 || !token.trim()) throw new Error("An enterprise ID and owner session are required.");
  const read = async (endpoint: string) => {
    const response = await request(`${apiUrl.replace(/\/$/, "")}/v1/financial/${endpoint}?businessId=${businessId}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error", signal,
    });
    if (!response.ok) throw new Error(response.status === 401 ? "Sign in again to export financial records." :
      response.status === 403 ? "Only the enterprise owner can export these records." : `Financial export failed (HTTP ${response.status}).`);
    const data = await response.json();
    if (data?.businessId !== businessId) throw new Error("The financial response belongs to a different enterprise.");
    return data;
  };
  const head = await read("head");
  const [recordPage, report] = await Promise.all([read("records"), read("report")]);
  const finalHead = await read("head");
  if (!Number.isSafeInteger(head.sequence) || head.sequence < 0 ||
      head.ownerAddress !== finalHead.ownerAddress || head.sequence !== finalHead.sequence || head.lastHash !== finalHead.lastHash ||
      head.sequence !== report.head?.sequence || head.lastHash !== report.head?.lastHash ||
      !Array.isArray(recordPage.records) || recordPage.records.length !== Math.min(head.sequence, 250) ||
      recordPage.records.some((record: { sequence: number; record_hash: string }, index: number) =>
        record.sequence !== head.sequence - index || (index === 0 && record.record_hash !== head.lastHash))) {
    throw new Error("The financial snapshot changed or is inconsistent. Retry the export.");
  }
  return {
    schemaVersion: 1, businessId, head, records: recordPage.records, report,
    coverage: { signedRecordsComplete: head.sequence <= 250, reportMayBeCapped: report.journalLineCount >= 10_000 },
  };
}
