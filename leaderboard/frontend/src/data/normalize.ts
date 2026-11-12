export function normalizeRecords<
  T extends { readonly execution_profile?: string },
>(records: readonly T[]) {
  return records.map((record) => ({
    ...record,
    execution_profile: record.execution_profile ?? 'local_single_host',
  }));
}
