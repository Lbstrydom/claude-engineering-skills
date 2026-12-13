/** Readers over a ship-preauth / record-authority verdict. */

/** Ids of the conditions that did not hold. */
export const failedIds = (v) => v.conditions.filter((c) => !c.ok).map((c) => c.id);

/** The reason recorded on condition `id`. */
export const reasonOf = (v, id) => v.conditions.find((c) => c.id === id).reason;
