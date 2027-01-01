// Apart from capabilities.ts, so the manifest and the lockfile name a capability without the schemas of a platform check.
import { z } from 'zod';

// What a package may do to the machine, as the compiler lists its functions. The compiler names nothing narrower than any
// IO, and says nothing at all of the environment and of threads.

// any-io: files, the network, processes, everything. contract-io: IO within a clause Rattle names `io`, whose text does
// not say reliably which. foreign-code: a function whose body does not stand in the Rattle sources of the package.
export const capabilitySchema = z.enum(['any-io', 'contract-io', 'foreign-code']);

export type Capability = z.infer<typeof capabilitySchema>;
