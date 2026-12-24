export interface PublicNgoNameInput {
  name?: string | null;
  displayName?: string | null;
}

/**
 * Returns the trimmed public-facing name for an NGO, preferring `displayName`
 * over `name`. Returns `null` when the NGO is absent or both fields are blank.
 */
export function getPublicNgoName(ngo: PublicNgoNameInput | null | undefined): string | null {
  if (!ngo) {
    return null;
  }

  const displayName = ngo.displayName?.trim();
  if (displayName) {
    return displayName;
  }

  const name = ngo.name?.trim();
  return name || null;
}
