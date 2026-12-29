type PairedEntries<TEntry> = {
  // Each entry of the later list once, in its order; before is null for one that came.
  current: { before: TEntry | null; after: TEntry; }[];
  // Each entry of the earlier list that none of the later one continues, in its order.
  gone: TEntry[];
};

// Each entry with the first one of the other list under the same key that no other took, by the first key, then what is
// left by the next. A package can write any number of them, so none is searched for.
export const pairEntries = <TEntry>(params: {
  before: TEntry[];
  after: TEntry[];
  pairKeys: ((entry: TEntry) => string)[];
}): PairedEntries<TEntry> =>
{
  // Each in an object of its own, so that one value standing twice in a list is two entries.
  const slotsBefore = params.before.map((entry) => ({ entry: entry }));
  const slotsAfter = params.after.map((entry) => ({ entry: entry }));
  const partners = new Map<{ entry: TEntry; }, { entry: TEntry; }>();
  const taken = new Set<{ entry: TEntry; }>();

  for (const getPairKey of params.pairKeys)
  {
    const slotsByKey = Map.groupBy(slotsBefore.filter((slot) => !taken.has(slot)), (slot) => getPairKey(slot.entry));
    const openSlots = new Map([...slotsByKey].map(([key, slots]) => [key, slots.values()]));

    for (const slot of slotsAfter.filter((slotAfter) => !partners.has(slotAfter)))
    {
      const partner = openSlots.get(getPairKey(slot.entry))?.next().value;

      if (partner !== undefined)
      {
        partners.set(slot, partner);
        taken.add(partner);
      }
    }
  }

  return {
    current: slotsAfter.map((slot) => ({ before: partners.get(slot)?.entry ?? null, after: slot.entry })),
    gone: slotsBefore.filter((slot) => !taken.has(slot)).map((slot) => slot.entry),
  };
};
