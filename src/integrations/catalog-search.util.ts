/**
 * Filter a provider catalog response `{ data: [...] }` by a case-insensitive
 * substring match across the given fields. Returns the original result when
 * search is empty or the payload is not a catalog shape.
 */
export function filterCatalogBySearch(
  result: unknown,
  search: string | undefined,
  fields: string[],
): unknown {
  const q = search?.trim().toLowerCase();
  if (!q) {
    return result;
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return result;
  }

  const catalog = result as { data?: unknown };
  if (!Array.isArray(catalog.data)) {
    return result;
  }

  const filtered = catalog.data.filter((item) => {
    if (!item || typeof item !== 'object') {
      return false;
    }
    const row = item as Record<string, unknown>;
    return fields.some((field) => {
      const value = row[field];
      return value != null && String(value).toLowerCase().includes(q);
    });
  });

  return {
    ...(result as Record<string, unknown>),
    data: filtered,
  };
}
