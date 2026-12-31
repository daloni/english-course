/**
 * Deletes a localStorage key and says whether it is gone for good. With no key stored, or no
 * localStorage at all, there is nothing left to come back. When `removeItem` throws, what matters
 * is whether the key can still be read: a browser that blocks the site storage entirely (the
 * getter or `getItem` throw as well) will not bring it back on the next visit either, so only a
 * key that is still readable makes the removal fail.
 */
export function removeStored(key: string): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key)
    }

    return true
  } catch {
    try {
      return localStorage.getItem(key) === null
    } catch {
      return true
    }
  }
}
