export function medianMs(tries: readonly (number | null)[]) {
  const values = tries
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  if (!values.length) return undefined;
  return (
    500 *
    (values[Math.floor(values.length / 2)]! +
      values[Math.floor((values.length - 1) / 2)]!)
  );
}
